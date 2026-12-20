// Server-only Cloudinary authenticated media storage service.
// Never import or expose this module or its credentials in browser code.
import { v2 as cloudinary } from "cloudinary";
import { env, optionalEnv, HttpError } from "./security.mjs";

const ALLOWED_RESOURCE_TYPES = new Set(["image", "video"]);
let cachedSignature = "";

export function cloudinaryConfig() {
  const cloudName = env("CLOUDINARY_CLOUD_NAME").trim();
  const apiKey = env("CLOUDINARY_API_KEY").trim();
  const apiSecret = env("CLOUDINARY_API_SECRET").trim();
  const uploadPreset = env("CLOUDINARY_UPLOAD_PRESET").trim();
  const authTokenKey = optionalEnv("CLOUDINARY_AUTH_TOKEN_KEY").trim();

  if (!/^[a-z0-9_-]{2,80}$/i.test(cloudName)) {
    throw new HttpError(503, "Invalid CLOUDINARY_CLOUD_NAME configuration.", {
      stage: "cloudinary_config",
      code: "INVALID_CLOUD_NAME"
    });
  }
  if (!uploadPreset || uploadPreset.length > 120) {
    throw new HttpError(503, "Invalid CLOUDINARY_UPLOAD_PRESET configuration.", {
      stage: "cloudinary_config",
      code: "INVALID_UPLOAD_PRESET"
    });
  }

  return { cloudName, apiKey, apiSecret, uploadPreset, authTokenKey };
}

function ensureConfigured() {
  const cfg = cloudinaryConfig();
  const sig = `${cfg.cloudName}|${cfg.apiKey}|${cfg.uploadPreset}|${Boolean(cfg.authTokenKey)}`;
  if (cachedSignature !== sig) {
    cloudinary.config({
      cloud_name: cfg.cloudName,
      api_key: cfg.apiKey,
      api_secret: cfg.apiSecret,
      secure: true,
      analytics: false
    });
    cachedSignature = sig;
  }
  return cfg;
}

export function assertResourceType(resourceType) {
  if (!ALLOWED_RESOURCE_TYPES.has(resourceType)) {
    throw new HttpError(400, "Invalid media resource type.", {
      stage: "cloudinary_validation",
      code: "INVALID_RESOURCE_TYPE"
    });
  }
  return resourceType;
}

export function toCloudinaryHttpError(error, stage = "cloudinary_operation") {
  if (error instanceof HttpError) return error;
  const httpStatus = Number(error?.http_code || error?.statusCode || error?.status || 0);
  const rawMessage = String(error?.message || error?.error?.message || "");
  const code = String(error?.code || error?.name || (httpStatus ? `HTTP_${httpStatus}` : "CloudinaryError"));

  if (httpStatus === 401 || /invalid signature|unknown api key|api secret/i.test(rawMessage)) {
    const isSig = /signature/i.test(rawMessage);
    return new HttpError(
      502,
      isSig
        ? `Cloudinary rejected the upload signature during ${stage}. Verify CLOUDINARY_API_SECRET and preset settings.`
        : `Cloudinary rejected server credentials during ${stage}. Verify CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET.`,
      { stage, code: isSig ? "INVALID_SIGNATURE" : "INVALID_CREDENTIALS" }
    );
  }
  if (httpStatus === 403 || /not allowed|forbidden|access denied/i.test(rawMessage)) {
    return new HttpError(
      502,
      `Cloudinary denied access during ${stage}. Verify the upload preset allows signed authenticated uploads for this resource type.`,
      { stage, code: "ACCESS_DENIED" }
    );
  }
  if (/upload preset.*not found|preset.*must be|must specify upload_preset/i.test(rawMessage)) {
    return new HttpError(
      502,
      `Cloudinary upload preset error during ${stage}. Verify CLOUDINARY_UPLOAD_PRESET matches your signed authenticated preset name.`,
      { stage, code: "INVALID_PRESET" }
    );
  }
  if (/already exists|overwrite/i.test(rawMessage)) {
    return new HttpError(
      409,
      "This file was already uploaded. Retry to finish saving its details.",
      { stage, code: "ASSET_EXISTS" }
    );
  }
  if (/file size too large|maximum.*size/i.test(rawMessage)) {
    return new HttpError(400, "File exceeds the allowed upload size.", { stage, code: "TOO_LARGE" });
  }
  if (/unsupported|invalid image|invalid video|invalid audio|resource format/i.test(rawMessage)) {
    return new HttpError(400, "That file format is not supported by media storage.", { stage, code: "UNSUPPORTED_FORMAT" });
  }
  if (code === "ENOTFOUND" || code === "ECONNREFUSED" || code === "ETIMEDOUT" || code === "TimeoutError") {
    return new HttpError(502, `Could not reach Cloudinary during ${stage}. Please try again.`, { stage, code });
  }
  return new HttpError(
    502,
    `Cloudinary media error (${httpStatus ? `HTTP ${httpStatus}` : code}) during ${stage}. Check Netlify function logs for details.`,
    { stage, code }
  );
}

// Generates a short-lived server-signed upload payload for direct browser uploads to Cloudinary.
// Audio and video both use resourceType = "video"; images use resourceType = "image".
export function createSignedUpload({ publicId, resourceType, expiresIn = 3600 }) {
  const cfg = ensureConfigured();
  assertResourceType(resourceType);
  if (!publicId || typeof publicId !== "string" || publicId.includes("..") || publicId.startsWith("/")) {
    throw new HttpError(400, "Invalid upload target identifier.", {
      stage: "cloudinary_sign",
      code: "INVALID_PUBLIC_ID"
    });
  }

  const timestamp = Math.floor(Date.now() / 1000);
  // Every parameter sent to Cloudinary's Upload API (except file, api_key, signature, resource_type)
  // must match the exact keys passed to api_sign_request.
  const paramsToSign = {
    public_id: publicId,
    timestamp,
    type: "authenticated",
    upload_preset: cfg.uploadPreset
  };

  const signature = cloudinary.utils.api_sign_request(paramsToSign, cfg.apiSecret);
  const uploadUrl = `https://api.cloudinary.com/v1_1/${encodeURIComponent(cfg.cloudName)}/${resourceType}/upload`;

  return {
    uploadUrl,
    cloudName: cfg.cloudName,
    apiKey: cfg.apiKey,
    signature,
    timestamp,
    uploadPreset: cfg.uploadPreset,
    publicId,
    resourceType,
    deliveryType: "authenticated",
    expiresIn
  };
}

// Server-side streaming upload fallback for small files (<= 4 MB) or recipient voice recordings.
export function uploadBuffer({ bytes, publicId, resourceType, contentType = "application/octet-stream" }) {
  const cfg = ensureConfigured();
  assertResourceType(resourceType);
  if (!Buffer.isBuffer(bytes) || !bytes.length) {
    throw new HttpError(400, "Missing upload file data.", { stage: "cloudinary_upload", code: "EMPTY_FILE" });
  }

  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        public_id: publicId,
        resource_type: resourceType,
        type: "authenticated",
        upload_preset: cfg.uploadPreset,
        overwrite: false
      },
      (error, result) => {
        if (error) return reject(toCloudinaryHttpError(error, "cloudinary_upload"));
        if (!result?.public_id) {
          return reject(new HttpError(502, "Cloudinary did not confirm the uploaded file.", {
            stage: "cloudinary_upload",
            code: "MISSING_RESULT"
          }));
        }
        resolve(result);
      }
    );
    stream.end(bytes);
  });
}

// Fetches authoritative asset metadata from Cloudinary Admin API (returns null if missing).
export async function getAsset(publicId, resourceType) {
  ensureConfigured();
  assertResourceType(resourceType);
  try {
    return await cloudinary.api.resource(publicId, {
      resource_type: resourceType,
      type: "authenticated"
    });
  } catch (error) {
    const status = Number(error?.http_code || error?.error?.http_code || 0);
    if (status === 404) return null;
    throw toCloudinaryHttpError(error, "cloudinary_resource_lookup");
  }
}

// Generates a signed CDN delivery URL for authenticated images, audio, and video.
// Supports HTTP Range requests (206 Partial Content) for smooth Safari/Chrome playback & seeking.
// If CLOUDINARY_AUTH_TOKEN_KEY is configured, adds an expiring __cld_token__ automatically.
export function signedDeliveryUrl({ publicId, resourceType, format, version, expiresIn = 600, transformation }) {
  const cfg = ensureConfigured();
  assertResourceType(resourceType);
  const options = {
    resource_type: resourceType,
    type: "authenticated",
    sign_url: true,
    secure: true,
    ...(format ? { format } : {}),
    ...(version ? { version } : {}),
    ...(transformation ? { transformation } : {})
  };
  if (cfg.authTokenKey) {
    options.auth_token = {
      key: cfg.authTokenKey,
      duration: Math.max(60, Math.min(3600, Number(expiresIn) || 600))
    };
  }
  return cloudinary.url(publicId, options);
}

// Generates a strictly time-limited download URL (expires_at enforced on all Cloudinary plans).
export function signedDownloadUrl({ publicId, resourceType, format, expiresIn = 600, attachment = false }) {
  ensureConfigured();
  assertResourceType(resourceType);
  const expiresAt = Math.floor(Date.now() / 1000) + Math.max(60, Math.min(3600, Number(expiresIn) || 600));
  return cloudinary.utils.private_download_url(publicId, format || "", {
    resource_type: resourceType,
    type: "authenticated",
    expires_at: expiresAt,
    attachment: Boolean(attachment)
  });
}

export async function destroyAsset(publicId, resourceType) {
  if (!publicId) return { result: "skipped" };
  ensureConfigured();
  assertResourceType(resourceType);
  try {
    return await cloudinary.uploader.destroy(publicId, {
      resource_type: resourceType,
      type: "authenticated",
      invalidate: true
    });
  } catch (error) {
    const status = Number(error?.http_code || error?.error?.http_code || 0);
    if (status === 404) return { result: "not found" };
    throw toCloudinaryHttpError(error, "cloudinary_delete");
  }
}

export async function destroyPrefix(prefix) {
  if (!prefix || typeof prefix !== "string" || !prefix.startsWith("lovecraft/invitations/")) {
    throw new HttpError(400, "Invalid deletion prefix.", {
      stage: "cloudinary_delete_prefix",
      code: "INVALID_PREFIX"
    });
  }
  ensureConfigured();
  for (const resourceType of ["image", "video"]) {
    try {
      await cloudinary.api.delete_resources_by_prefix(prefix, {
        resource_type: resourceType,
        type: "authenticated",
        invalidate: true
      });
    } catch (error) {
      const status = Number(error?.http_code || error?.error?.http_code || 0);
      if (status !== 404) throw toCloudinaryHttpError(error, "cloudinary_delete_prefix");
    }
  }
}
