import { app, ensureRecipeSchema } from "../server/new_index.js";

let initialized;

export default async function handler(req, res) {
    initialized ??= ensureRecipeSchema();
    await initialized;
    return app(req, res);
}
