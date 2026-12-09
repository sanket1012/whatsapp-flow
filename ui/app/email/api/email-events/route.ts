import { NextRequest } from "next/server";

const AGENT_URL = process.env.AGENT_URL ?? "http://localhost:8000";

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest) {
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      let agentRes: Response;
      try {
        agentRes = await fetch(`${AGENT_URL}/api/email-events`, {
          headers: { Accept: "text/event-stream" },
          // @ts-ignore — Node 18+ supports this to disable buffering
          duplex: "half",
        });
      } catch (e) {
        controller.enqueue(encoder.encode(`data: {"type":"error"}\n\n`));
        controller.close();
        return;
      }

      const reader = agentRes.body?.getReader();
      if (!reader) {
        controller.close();
        return;
      }

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          controller.enqueue(value);
        }
      } catch {
        // client disconnected
      } finally {
        reader.cancel();
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "X-Accel-Buffering": "no",
      Connection: "keep-alive",
    },
  });
}
