import { json, corsHeaders, preflight } from "./http.js";

/** Durable Object 实例名：目前所有用户共用一个 XChat DO */
const DO_NAME = "global";

/** token 有效期：1 小时 */
const TOKEN_TTL_MS = 3600 * 1000;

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

		// 除 /__do 之外的路径：明确返回 404，避免 "The script will never generate a response"
		return new Response(JSON.stringify({ ok: false, error: "Not found" }), {
			status: 404,
			headers: { "Content-Type": "application/json; charset=utf-8" },
		});
	}

	/** 把 action 分发到具体处理函数 */
	async dispatch(action, params = {}) {
		switch (action) {
			case "login":
				return this.login(params);
			case "register":
				return this.register(params);
			case "logout":
				return this.logout(params);
			case "deleteExpiredTokens":
				return this.deleteExpiredTokens();
			default:
				return { status: 404, body: { ok: false, error: "Unknown action: " + action } };
		}
	}

	/** 读取用户记录；兼容早期直接把 password 字符串存进 KV 的格式 */
	async getUser(name) {
		const user = await this.state.storage.get(`user:${name}`);
		if (!user) return null;
		if (typeof user === "string") return { password: user };
		return user;
	}

	async login({ name, password } = {}) {
		if (!name || !password) {
			return { status: 400, body: { ok: false, error: "Invalid name or password" } };
		}

		const user = await this.getUser(name);
		if (!user) {
			return { status: 400, body: { ok: false, error: "User not found" } };
		}
		if (user.password !== password) {
			return { status: 400, body: { ok: false, error: "Invalid password" } };
		}

		const token = crypto.randomUUID();
		const now = Date.now();
		await this.state.storage.put(`token:${token}`, {
			name,
			createdAt: now,
			expiredAt: now + TOKEN_TTL_MS,
		});
		return { status: 200, body: { ok: true, token } };
	}

	async register({ name, password } = {}) {
		if (!name || !password) {
			return { status: 400, body: { ok: false, error: "Invalid name or password" } };
		}
		if (await this.getUser(name)) {
			return { status: 400, body: { ok: false, error: "User already exists" } };
		}

		const token = crypto.randomUUID();
		const now = Date.now();
		await this.state.storage.put(`user:${name}`, { password, createdAt: now });
		await this.state.storage.put(`token:${token}`, {
			name,
			createdAt: now,
			expiredAt: now + TOKEN_TTL_MS,
		});
		return { status: 200, body: { ok: true, token } };
	}

	async logout({ token } = {}) {
		if (!token) {
			return { status: 400, body: { ok: false, error: "Invalid token" } };
		}
		await this.state.storage.delete(`token:${token}`);
		return { status: 200, body: { ok: true } };
	}

	/** 清理过期的 token */
	async deleteExpiredTokens() {
		const now = Date.now();
		let removed = 0;
		const tokens = await this.state.storage.list({ prefix: "token:" });
		for (const [key, value] of tokens) {
			if (!value || !value.expiredAt || value.expiredAt < now) {
				await this.state.storage.delete(key);
				removed++;
			}
		}
		return { status: 200, body: { ok: true, removed } };
	}
}

export default {
	async fetch(request, env, ctx) {
		const url = new URL(request.url);
		const path = url.pathname;

		// CORS 预检
		if (request.method === "OPTIONS") return preflight();

		// 顺手清理过期 token，失败不影响主流程
		if (ctx && typeof ctx.waitUntil === "function") {
			ctx.waitUntil(this.cleanupExpiredTokens(env));
		}

		switch (path) {
			case "/api/hello":
				return new Response("Hello, XChat!", { headers: corsHeaders() });
			case "/api/health":
				return json({ ok: true, t: Date.now() }, 200, request);
			case "/api/login":
			case "/api/register":
			case "/api/logout":
				return this.callDO(env, path.slice("/api/".length), Object.fromEntries(url.searchParams), request);
			case "/api/deleteExpiredTokens":
				return this.callDO(env, "deleteExpiredTokens", {}, request);
			default: {
				// 未命中的路径交给 DO（后续聊天逻辑挂在这里）
				const stub = this.getStub(env);
				if (!stub) return json({ ok: false, error: "XChat binding not found" }, 500, request);
				return stub.fetch(request);
			}
		}
	},

	getStub(env) {
		const xchat = env && (env.XChat || env.XCHAT);
		if (!xchat) return null;
		return xchat.get(xchat.idFromName(DO_NAME));
	},

	/** 把 /api/* 请求转发给 DO 的 /__do */
	async callDO(env, action, params, request) {
		const stub = this.getStub(env);
		if (!stub) return json({ ok: false, error: "XChat binding not found" }, 500, request);

		const res = await stub.fetch("https://xchat.internal/__do", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ action, params }),
		});

		const data = await res.json().catch(() => ({ ok: false, error: "Bad response from Durable Object" }));
		return json(data, res.status, request);
	},

	async cleanupExpiredTokens(env) {
		try {
			const stub = this.getStub(env);
			if (!stub) return;
			await stub.fetch("https://xchat.internal/__do", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "deleteExpiredTokens" }),
			});
		} catch (e) {
			console.warn("cleanupExpiredTokens failed:", e && e.message ? e.message : e);
		}
	},
};
