/**
 * HTTP 工具：统一 CORS + JSON 响应
 * 注意：本文件是 ES Module，不能在顶层写 return。
 */

/** 允许跨域的来源。生产环境建议改成你的 Pages 域名，如 "https://xxx.github.io" */
const ALLOWED_ORIGIN = "*";

/** 生成 CORS 响应头（函数形式，供各处调用） */
export function corsHeaders(extra = {}) {
    return {
        "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization",
        "Access-Control-Max-Age": "86400",
        ...extra,
    };
}

/** 处理 OPTIONS 预检请求 */
export function preflight() {
    return new Response(null, { status: 204, headers: corsHeaders() });
}

/**
 * 返回 JSON 响应
 * @param {any} data 要序列化的对象
 * @param {number} status HTTP 状态码
 * @param {Request|null} request 原始请求（用于回显 Origin，可省略）
 */
export function json(data, status = 200, request = null) {
    const extra = { "Content-Type": "application/json; charset=utf-8" };
    if (request) {
        const origin = request.headers.get("Origin");
        if (origin) extra["Access-Control-Allow-Origin"] = origin;
        extra["Vary"] = "Origin";
    }
    return new Response(JSON.stringify(data), {
        status,
        headers: corsHeaders(extra),
    });
}