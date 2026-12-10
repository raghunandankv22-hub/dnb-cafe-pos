let cachedHandler = null;

exports.handler = async (event, context) => {
  process.env.NETLIFY = 'true';
  if (!cachedHandler) {
    const [{ default: serverless }, { createApp }] = await Promise.all([
      import('serverless-http'),
      import('../../server/index.js'),
    ]);
    const { app } = await createApp(undefined, { enableWs: false });
    cachedHandler = serverless(app);
  }
  return cachedHandler(event, context);
};
