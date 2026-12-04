import type { FastifyInstance } from 'fastify';
import type { ApiContext, SseEvent } from '../context.js';

export async function registerEventRoutes(app: FastifyInstance, ctx: ApiContext): Promise<void> {
  app.get('/api/v1/events/stream', async (req, reply) => {
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });

    const send = (evt: SseEvent) => {
      reply.raw.write(`event: ${evt.type}\ndata: ${JSON.stringify(evt)}\n\n`);
    };

    send({
      type: 'connected',
      timestamp: new Date().toISOString(),
      data: { network: ctx.config.network },
    });

    const listener = (evt: SseEvent) => send(evt);
    ctx.events.on('event', listener);

    const heartbeat = setInterval(() => {
      reply.raw.write(': keepalive\n\n');
    }, 20_000);

    req.raw.on('close', () => {
      clearInterval(heartbeat);
      ctx.events.off('event', listener);
    });

    return reply;
  });
}
