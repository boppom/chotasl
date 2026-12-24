import type { IncomingMessage, ServerResponse } from 'node:http';
import { createApiApp } from '../server/createApp.js';

const app = createApiApp();

export default function handler(req: IncomingMessage, res: ServerResponse) {
  if (req.url) {
    const [pathname, search = ''] = req.url.split('?');
    if (pathname === '/api' || pathname === '/api/') {
      const params = new URLSearchParams(search);
      const pathParam = params.get('path');
      if (pathParam) {
        params.delete('path');
        const rest = params.toString();
        req.url = `/api/${pathParam.replace(/^\/+/, '')}${rest ? `?${rest}` : ''}`;
      }
    }
  }
  return app(req as Parameters<typeof app>[0], res as Parameters<typeof app>[1]);
}
