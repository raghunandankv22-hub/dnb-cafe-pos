const serverless = require('serverless-http');
const { createApp } = require('../../server/index.js');

let cachedHandler = null;

exports.handler = async (event, context) => {
  process.env.NETLIFY = 'true';
  if (!cachedHandler) {
    const { app } = await createApp(undefined, { enableWs: false });
    cachedHandler = serverless(app);
  }
  return cachedHandler(event, context);
};
