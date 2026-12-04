import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createRifyuhMcpServer } from "@/mcp/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handle(req: Request): Promise<Response> {
  const server = createRifyuhMcpServer();
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(req);
}

export const POST = handle;
export const GET = async () =>
  Response.json({
    name: "rifyuh",
    transport: "streamable-http",
    usage: "POST JSON-RPC (initialize, tools/list, tools/call) to this URL",
    tools: ["preflight_payment", "simulate_payment", "verify_receipt"],
  });
