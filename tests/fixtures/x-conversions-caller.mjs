export default {
  async fetch(request, env) {
    return Response.json(await env.X_CONVERSIONS.purchase(await request.json()));
  },
};
