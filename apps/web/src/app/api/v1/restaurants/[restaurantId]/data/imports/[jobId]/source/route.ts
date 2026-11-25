import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  parseJsonBody,
} from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { requirePortabilityOwner, uploadImportSourceInTx } from "@/lib/portability-engine";
import { mapPortabilityError, uuidParamSchema } from "@/lib/portability-route-helpers";
import { uploadImportSourceJsonBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { PORTABILITY_LIMITS_V42 } from "@ros/domain";

export async function PUT(
  request: Request,
  context: { params: Promise<{ restaurantId: string; jobId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, jobId } = await context.params;
    if (
      !uuidParamSchema.safeParse(restaurantId).success ||
      !uuidParamSchema.safeParse(jobId).success
    ) {
      return apiError(400, "INVALID_INPUT", "Identifiants invalides.", requestId);
    }

    const contentLengthHeader = request.headers.get("content-length");
    if (contentLengthHeader) {
      const contentLen = Number(contentLengthHeader);
      // Garde précoce anti-DoS (tolère surcoût base64 JSON ~35 % avant contrôle exact octets)
      if (Number.isFinite(contentLen) && contentLen > PORTABILITY_LIMITS_V42.maxFileSizeBytes * 1.45) {
        return apiError(
          413,
          "FILE_TOO_LARGE",
          "Taille maximale de 10 Mo dépassée (DEC-089).",
          requestId,
        );
      }
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
      let filename = request.headers.get("x-file-name")?.trim() || "import.csv";
      let mimeType: string | null = contentType || null;
      let bytes: Uint8Array;

      if (contentType.includes("multipart/form-data")) {
        const form = await request.formData();
        const fileEntry = form.get("file");
        if (!fileEntry || typeof fileEntry === "string") {
          return apiError(
            400,
            "INVALID_FILE_FORMAT",
            "Champ multipart 'file' manquant.",
            requestId,
          );
        }
        filename = fileEntry.name || filename;
        mimeType = fileEntry.type || null;
        bytes = new Uint8Array(await fileEntry.arrayBuffer());
      } else if (contentType.includes("application/json")) {
        const parsedJson = await parseJsonBody(request, requestId, {
          maxBytes: Math.ceil(PORTABILITY_LIMITS_V42.maxFileSizeBytes * 1.45),
        });
        if (!parsedJson.ok) return parsedJson.response;
        const parsed = uploadImportSourceJsonBodySchema.safeParse(parsedJson.body);
        if (!parsed.success) {
          return apiValidationError(parsed.error, requestId);
        }
        filename = parsed.data.filename;
        mimeType = parsed.data.mimeType ?? null;
        bytes =
          parsed.data.encoding === "base64"
            ? new Uint8Array(Buffer.from(parsed.data.content, "base64"))
            : new TextEncoder().encode(parsed.data.content);
      } else {
        bytes = new Uint8Array(await request.arrayBuffer());
      }

      const job = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          await requirePortabilityOwner(client, restaurantId, authCtx.user.id, "data:import");
          return uploadImportSourceInTx(client, restaurantId, jobId, authCtx.user.id, {
            filename,
            mimeType,
            bytes,
          });
        },
        { userId: authCtx.user.id },
      );

      return apiSuccess({ job }, requestId);
    });
  } catch (error) {
    return mapPortabilityError(error, requestId, "PUT /data/imports/[jobId]/source");
  }
}
