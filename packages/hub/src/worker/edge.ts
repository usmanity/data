import { env } from "cloudflare:workers";
import { Hono } from "hono";

// Edge mode (data.usmanity.com on Cloudflare): no database. Allowlisted GET routes are fetched
// from the self-hosted hub with the HUB_TOKEN secret, and everything the allowlist forwards is
// public. Responses are cached so the site keeps working, slightly stale, while the hub is down.
const FORWARDED = ["/api/summary"];
// Short, so a hub update shows up within a minute; the hub call is cheap. The 30-day copy is
// only the fallback for when the hub is down.
const FRESH_MS = 60 * 1000;
const STORE_SECONDS = 30 * 24 * 60 * 60;
const HUB_TIMEOUT_MS = 5000;

const hub = env as unknown as { HUB_URL: string; HUB_TOKEN?: string };

export const edge = new Hono().basePath("/api");

edge.get("/health", (c) => c.json({ ok: true, mode: "edge" }));

for (const path of FORWARDED) {
	edge.get(path.slice("/api".length), async (c) => {
		// A caller carrying its own token (the private view) is sent to the hub with THAT token, never HUB_TOKEN,
		// and the answer is never cached or shared: the hub alone decides what the token may see.
		const own = c.req.header("authorization");
		if (own) {
			try {
				const res = await fetch(hub.HUB_URL + path, {
					headers: { authorization: own },
					signal: AbortSignal.timeout(HUB_TIMEOUT_MS),
				});
				return new Response(await res.text(), {
					status: res.status,
					headers: {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "no-store, private",
						vary: "authorization",
					},
				});
			} catch (err) {
				console.error(`hub fetch ${path} (own token) failed: ${(err as Error).message}`);
				return c.json({ error: "hub_unavailable" }, 502);
			}
		}
		const cache = await caches.open("hub");
		const key = new Request(new URL(path, c.req.url).toString());
		const cached = await cache.match(key);
		const fetchedAt = Number(cached?.headers.get("x-hub-fetched-at") ?? 0);
		if (cached && Date.now() - fetchedAt < FRESH_MS) return withCacheState(cached, "fresh");

		try {
			const res = await fetch(hub.HUB_URL + path, {
				headers: { authorization: `Bearer ${hub.HUB_TOKEN ?? ""}` },
				signal: AbortSignal.timeout(HUB_TIMEOUT_MS),
			});
			if (!res.ok) throw new Error(`hub answered ${res.status}`);
			const body = await res.text();
			const stored = new Response(body, {
				headers: {
					"content-type": "application/json; charset=utf-8",
					"cache-control": `public, max-age=${STORE_SECONDS}`,
					"x-hub-fetched-at": String(Date.now()),
				},
			});
			c.executionCtx.waitUntil(cache.put(key, stored.clone()));
			return withCacheState(stored, "miss");
		} catch (err) {
			console.error(`hub fetch ${path} failed: ${(err as Error).message}`);
			if (cached) return withCacheState(cached, "stale");
			return c.json({ error: "hub_unavailable" }, 502);
		}
	});
}

edge.notFound((c) => c.json({ error: "not_found" }, 404));

// Browsers revalidate on every load so they never sit on old numbers; x-cache says where the
// answer came from.
function withCacheState(res: Response, state: "fresh" | "miss" | "stale"): Response {
	const out = new Response(res.body, res);
	out.headers.set("cache-control", "no-cache");
	out.headers.set("x-cache", state);
	// A stale answer means the hub (home) could not be reached: say when it was last reached, so the page can say
	// "can't reach home" instead of presenting old readings as current.
	const fetchedAt = Number(res.headers.get("x-hub-fetched-at") ?? 0);
	if (state === "stale" && fetchedAt) out.headers.set("x-hub-last-contact", String(Math.floor(fetchedAt / 1000)));
	out.headers.delete("x-hub-fetched-at");
	return out;
}
