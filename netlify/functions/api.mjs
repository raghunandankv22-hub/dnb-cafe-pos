import serverless from 'serverless-http';
import { createApp } from '../../server/index.js';

let cachedHandler = null;

export const handler = async (event, context) => {
  process.env.NETLIFY = 'true';
  if (!cachedHandler) {
    const { app } = await createApp(undefined, { enableWs: false });
    cachedHandler = serverless(app);
  }
  return cachedHandler(event, context);
};
