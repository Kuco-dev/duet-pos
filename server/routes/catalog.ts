import type { FastifyInstance, FastifyRequest } from "fastify";
import type { AppContext } from "../app.ts";
import { HttpError, badRequest } from "../util.ts";
import { storeImage } from "../services/media.ts";

export function idParam(req: FastifyRequest<{ Params: { id: string } }>): number {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw badRequest("잘못된 ID입니다.");
  return id;
}

async function readUpload(req: FastifyRequest): Promise<Buffer> {
  const file = await req.file();
  if (!file) throw badRequest("업로드할 이미지를 선택하세요.");
  const buf = await file.toBuffer();
  if (file.file.truncated) throw new HttpError(413, "FILE_TOO_LARGE", "이미지 용량은 8MB 이하여야 합니다.");
  return buf;
}

export async function registerCatalogRoutes(app: FastifyInstance, ctx: AppContext) {
  const { catalog, config } = ctx;
  const seller = { preHandler: ctx.requireSeller };
  const dev = (req: FastifyRequest) => req.seller?.deviceId ?? null;

  app.get("/api/catalog", seller, async () => catalog.catalog());

  app.post("/api/products", seller, async (req) => catalog.createProduct(req.body, dev(req)));
  app.patch<{ Params: { id: string } }>("/api/products/:id", seller, async (req) => catalog.updateProduct(idParam(req), req.body, dev(req)));
  app.post<{ Body: { ids: number[] } }>("/api/products/reorder", seller, async (req) => {
    catalog.reorderProducts(req.body?.ids ?? [], dev(req));
    return catalog.catalog();
  });

  app.post<{ Params: { id: string } }>("/api/products/:id/image", seller, async (req) => {
    const id = idParam(req);
    catalog.productRow(id);
    const rel = await storeImage(config.mediaDir, "products", await readUpload(req), { maxSize: 900 });
    return catalog.setProductImage(id, rel, dev(req));
  });
  app.delete<{ Params: { id: string } }>("/api/products/:id/image", seller, async (req) => catalog.setProductImage(idParam(req), null, dev(req)));

  app.post<{ Params: { id: string } }>("/api/products/:id/variants", seller, async (req) => catalog.createVariant(idParam(req), req.body, dev(req)));
  app.post<{ Params: { id: string }; Body: { ids: number[] } }>("/api/products/:id/variants/reorder", seller, async (req) =>
    catalog.reorderVariants(idParam(req), req.body?.ids ?? [], dev(req)),
  );
  app.patch<{ Params: { id: string } }>("/api/variants/:id", seller, async (req) => catalog.updateVariant(idParam(req), req.body, dev(req)));
  app.post<{ Params: { id: string } }>("/api/variants/:id/image", seller, async (req) => {
    const id = idParam(req);
    catalog.variantRow(id);
    const rel = await storeImage(config.mediaDir, "variants", await readUpload(req), { maxSize: 900 });
    return catalog.setVariantImage(id, rel, dev(req));
  });
  app.delete<{ Params: { id: string } }>("/api/variants/:id/image", seller, async (req) => catalog.setVariantImage(idParam(req), null, dev(req)));

  app.post("/api/categories", seller, async (req) => catalog.createCategory(req.body, dev(req)));
  app.patch<{ Params: { id: string } }>("/api/categories/:id", seller, async (req) => catalog.updateCategory(idParam(req), req.body, dev(req)));
}

export { readUpload };
