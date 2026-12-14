import { json, corsHeaders } from "./http.js";

export class XChat {
	constructor(state, env) {
		this.state = state;
		this.env = env;
	}

	async fetch(request) {
        const url = new URL(request.url);

        if (url.pathname === "/__do") {
            // DO 的 fetch() 必须返回 Response（不能直接返回普通对象），
            // 这里把 dispatch() 的 {status, body} 结果包成标准 JSON Response。
            try {
                const body = await request.json();
                const result = await this.dispatch(body.action, body.params || {});
                return new Response(JSON.stringify(result.body), {
                    status: result.status,
                    headers: { "Content-Type": "application/json; charset=utf-8" },
                });
            } catch (e) {
                return new Response(
                    JSON.stringify({ ok: false, error: "Durable Object error: " + (e && e.message ? e.message : e) }),
                    { status: 500, headers: { "Content-Type": "application/json; charset=utf-8" } }
                );
            }
		}
	}
}
export default {
	async fetch(request, env) {
		const url = new URL(request.url);
		const path = url.pathname;

		this.handleDeleteExpiredTokens(request, env);

		switch (path) {
			case "/api/hello":
				return new Response("Hello, XChat!");
				break;
			case "/api/health":
				return json({ ok: true, t: Date.now() }, 200, request);
				break;
			case "/api/login":
				return this.handleLogin(request, env);
				break;
			case "/api/register":
				return this.handleRegister(request, env);
				break;
			case "/api/logout":
				return this.handleLogout(request, env);
				break;
			case "api/deleteExpiredTokens":
				return this.handleDeleteExpiredTokens(request, env, true);
				break;
			default:
				const xchat = env.XCHAT;
				if (xchat === undefined) return new Response("XChat not found", { status: 404 });
				return await xchat.fetch(request);
		}
	},
	async handleLogin(request, env) {
		const name = url.searchParams.get("name");
		const password = url.searchParams.get("password");
		if (!name || !password) {return json({ok: false, error: "Invalid name or password"}, 400);}
		if (!this.state.storage.get(`user:${name}`)) {return json({ok: false, error: "User not found"}, 400);}
		if (this.state.storage.get(`user:${name}`).password !== password) {return json({ok: false, error: "Invalid password"}, 400);}
		const token = crypto.randomUUID();
		const now = Date.now();
		this.state.storage.put(`token:${token}`, {
			name,
			createdAt: now,
			expiredAt: now + 3600 * 1000, // 1小时后过期
		}); // 1小时后过期
		return json({ ok: true, token }, 200, request);
	},
	async handleRegister(request, env) {
		const name = url.searchParams.get("name");
		const password = url.searchParams.get("password");
		if (!name || !password) {return json({ok: false, error: "Invalid name or password"}, 400);}
		if (this.state.storage.get(`user:${name}`)) {return json({ok: false, error: "User already exists"}, 400);}
		const token = this.state.storage.put(`token:${name}`, crypto.randomUUID());
		this.state.storage.put(`user:${name}`, password);
		return json({ ok: true, token }, 200, request);
	},
	async handleLogout(request, env) {
		const token = url.searchParams.get("token");
		if (!token) {return json({ok: false, error: "Invalid token"}, 400)};
		return json({ ok: true }, 200, request);
	},
	async handleDeleteExpiredTokens(request, env, response=false) {
		for (const key of Object.keys(this.state.storage)) {
			if (key.startsWith("token:") && this.state.storage.get(key).expiredAt < Date.now()) {
				this.state.storage.delete(key);
			}
		}
		if (response) return json({ ok: true }, 200, request);
	},
};