// OpenAI plugin directory domain proof (task_284): the portal hands out a token and fetches it at
// /.well-known/openai-apps-challenge (rewritten here in next.config.mjs). The token comes from the CI
// variable OPENAI_APPS_CHALLENGE through the deploy's .env; without it the path is a plain 404, so
// nothing claims a verification that was never set up.
export const dynamic = "force-dynamic";

export function GET(): Response {
  const token = process.env.OPENAI_APPS_CHALLENGE?.trim();
  if (!token) return new Response("Not found\n", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  return new Response(token, {
    status: 200,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-cache" },
  });
}
