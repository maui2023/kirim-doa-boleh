// Optional stateless Cloudflare Worker relay for public GitHub Pages visitors.
// Purpose: Forwards /submit and /complete requests to GitHub Actions workflow_dispatch
// WITHOUT exposing a GitHub Token in frontend JS and WITHOUT touching DOA_ENCRYPTION_KEY.
//
// Cloudflare Worker Secrets required:
//   GITHUB_TOKEN  -> Fine-grained PAT with Actions (Read and Write) on maui2023/kirim-doa-boleh
// Optional Worker Env Vars:
//   GITHUB_OWNER  -> default "maui2023"
//   GITHUB_REPO   -> default "kirim-doa-boleh"
//   GITHUB_BRANCH -> default "main"
//   ALLOWED_ORIGIN -> e.g. "https://maui2023.github.io" (defaults to "*")

export default {
  async fetch(request, env) {
    const allowedOrigin = env.ALLOWED_ORIGIN || "*";
    const corsHeaders = {
      "Access-Control-Allow-Origin": allowedOrigin,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type"
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    if (request.method !== "POST") {
      return jsonResponse({ error: "Method not allowed" }, 405, corsHeaders);
    }

    if (!env.GITHUB_TOKEN) {
      return jsonResponse({ error: "GITHUB_TOKEN secret is not configured" }, 500, corsHeaders);
    }

    const owner = env.GITHUB_OWNER || "maui2023";
    const repo = env.GITHUB_REPO || "kirim-doa-boleh";
    const ref = env.GITHUB_BRANCH || "main";
    const url = new URL(request.url);

    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON body" }, 400, corsHeaders);
    }

    let workflowFile;
    let inputs;
    if (url.pathname === "/submit") {
      workflowFile = "submit-doa.yml";
      inputs = {
        sender_name: String(body.sender_name || "[Tersulit]"),
        sender_phone: String(body.sender_phone || ""),
        category: String(body.category || "Umum"),
        doa_content: String(body.doa_content || "[Tersulit]"),
        doa_id: String(body.doa_id || ""),
        key_hash: String(body.key_hash || ""),
        payload_encrypted: String(body.payload_encrypted || "")
      };
    } else if (url.pathname === "/complete") {
      workflowFile = "unlock-doa.yml";
      inputs = {
        doa_id: String(body.doa_id || ""),
        secret_key: String(body.secret_key || ""),
        action: "complete"
      };
    } else {
      return jsonResponse({ error: "Unknown endpoint" }, 404, corsHeaders);
    }

    const ghResp = await fetch(
      `https://api.github.com/repos/${owner}/${repo}/actions/workflows/${workflowFile}/dispatches`,
      {
        method: "POST",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${env.GITHUB_TOKEN}`,
          "Content-Type": "application/json",
          "User-Agent": "kirim-doa-relay",
          "X-GitHub-Api-Version": "2022-11-28"
        },
        body: JSON.stringify({ ref, inputs })
      }
    );

    if (!ghResp.ok) {
      const detail = await ghResp.text();
      return jsonResponse(
        { error: `GitHub dispatch failed (${ghResp.status})`, detail },
        502,
        corsHeaders
      );
    }

    return jsonResponse({ ok: true, dispatched: workflowFile }, 202, corsHeaders);
  }
};

function jsonResponse(data, status, extraHeaders) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...extraHeaders
    }
  });
}
