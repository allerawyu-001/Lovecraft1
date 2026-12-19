// Server-only Backblaze B2 S3-compatible storage service.
// Never import or expose this module or its credentials in browser code.
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { env, HttpError } from "./security.mjs";

const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.0\.0\.0|\[::1?\])/i;
let cachedKey = "";
let cachedClient = null;

export function normalizeEndpoint(raw) {
  const trimmed = String(raw || "").trim().replace(/\/+$/, "");
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new HttpError(503, "Invalid B2_ENDPOINT configuration. Use https://s3.<region>.backblazeb2.com.", {
      stage: "b2_config",
      code: "INVALID_B2_ENDPOINT"
    });
  }
  if (parsed.protocol !== "https:" || PRIVATE_HOST.test(parsed.hostname)) {
    throw new HttpError(503, "B2_ENDPOINT must be a public HTTPS endpoint (e.g. https://s3.us-east-005.backblazeb2.com).", {
      stage: "b2_config",
      code: "INVALID_B2_ENDPOINT"
    });
  }
  return parsed.origin;
}

export function toB2HttpError(error, stage = "b2_operation") {
  if (error instanceof HttpError) return error;
  const httpStatus = error?.$metadata?.httpStatusCode || 0;
  const code = String(error?.Code || error?.name || "B2Error");
  if (code === "AccessDenied" || httpStatus === 403) {
    return new HttpError(
      502,
      `Backblaze B2 denied access (403 ${code}) during ${stage}. Verify the Application Key has read/write/delete/list permissions for this bucket and does not restrict the "invitations/" prefix.`,
      { stage, code }
    );
  }
  if (code === "InvalidAccessKeyId" || code === "SignatureDoesNotMatch") {
    return new HttpError(
      502,
      `Backblaze B2 rejected server credentials (${code}) during ${stage}. Verify B2_APPLICATION_KEY_ID, B2_APPLICATION_KEY, and B2_REGION.`,
      { stage, code }
    );
  }
  if (code === "NoSuchBucket" || (httpStatus === 404 && code.includes("Bucket"))) {
    return new HttpError(
      502,
      `Backblaze B2 bucket not found (${code}) during ${stage}. Verify B2_BUCKET_NAME and B2_ENDPOINT.`,
      { stage, code }
    );
  }
  if (code === "ENOTFOUND" || code === "ECONNREFUSED" || code === "ETIMEDOUT" || code === "TimeoutError") {
    return new HttpError(
      502,
      `Server could not reach Backblaze B2 (${code}) during ${stage}. Verify B2_ENDPOINT.`,
      { stage, code }
    );
  }
  return new HttpError(
    502,
    `Backblaze B2 storage error (${code}${httpStatus ? `, HTTP ${httpStatus}` : ""}) during ${stage}. Check Netlify function logs for details.`,
    { stage, code }
  );
}

export function b2Config() {
  return {
    accessKeyId: env("B2_APPLICATION_KEY_ID").trim(),
    secretAccessKey: env("B2_APPLICATION_KEY").trim(),
    bucket: env("B2_BUCKET_NAME").trim(),
    endpoint: normalizeEndpoint(env("B2_ENDPOINT")),
    region: env("B2_REGION").trim()
  };
}

export function b2EndpointOrigin() {
  return normalizeEndpoint(env("B2_ENDPOINT"));
}

export function s3Client() {
  const cfg = b2Config();
  const signature = `${cfg.endpoint}|${cfg.region}|${cfg.bucket}|${cfg.accessKeyId}`;
  if (cachedClient && cachedKey === signature) return { client: cachedClient, bucket: cfg.bucket };
  cachedClient = new S3Client({
    region: cfg.region,
    endpoint: cfg.endpoint,
    forcePathStyle: false, // Backblaze B2 S3 API requires virtual-hosted style (bucket.endpoint)
    // Keep browser presigned PUT URLs free of extra x-amz-checksum-* query params unsupported by B2 CORS PUTs.
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    credentials: {
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey
    }
  });
  cachedKey = signature;
  return { client: cachedClient, bucket: cfg.bucket };
}

export async function presignPut({ key, contentType, expiresIn = 600 }) {
  try {
    const { client, bucket } = s3Client();
    const command = new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      ContentType: contentType
    });
    const url = await getSignedUrl(client, command, { expiresIn });
    return { url, headers: { "Content-Type": contentType }, expiresIn };
  } catch (error) {
    throw toB2HttpError(error, "b2_presign_put");
  }
}

export async function presignGet({ key, expiresIn = 600, responseContentType }) {
  try {
    const { client, bucket } = s3Client();
    const command = new GetObjectCommand({
      Bucket: bucket,
      Key: key,
      ...(responseContentType ? { ResponseContentType: responseContentType } : {})
    });
    return getSignedUrl(client, command, { expiresIn });
  } catch (error) {
    throw toB2HttpError(error, "b2_presign_get");
  }
}

export async function headObject(key) {
  const { client, bucket } = s3Client();
  try {
    const out = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return {
      exists: true,
      size: typeof out.ContentLength === "number" ? out.ContentLength : null,
      contentType: out.ContentType || null
    };
  } catch (error) {
    const code = error?.$metadata?.httpStatusCode;
    if (code === 404 || error?.name === "NotFound" || error?.Code === "NotFound") {
      return { exists: false, size: null, contentType: null };
    }
    throw toB2HttpError(error, "b2_head");
  }
}

export async function getObjectBytes(key, maxBytes) {
  try {
    const { client, bucket } = s3Client();
    const out = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    if (typeof out.ContentLength === "number" && maxBytes && out.ContentLength > maxBytes) {
      throw new HttpError(400, "Object exceeds maximum allowed size.", { stage: "b2_get", code: "TOO_LARGE" });
    }
    const arr = await out.Body.transformToByteArray();
    const buf = Buffer.from(arr);
    if (maxBytes && buf.length > maxBytes) {
      throw new HttpError(400, "Object exceeds maximum allowed size.", { stage: "b2_get", code: "TOO_LARGE" });
    }
    return buf;
  } catch (error) {
    throw toB2HttpError(error, "b2_get");
  }
}

export async function putObjectBytes({ key, bytes, contentType }) {
  try {
    const { client, bucket } = s3Client();
    await client.send(new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: bytes,
      ContentType: contentType
    }));
  } catch (error) {
    throw toB2HttpError(error, "b2_put");
  }
}

export async function deleteObject(key) {
  if (!key) return;
  const { client, bucket } = s3Client();
  try {
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  } catch (error) {
    const code = error?.$metadata?.httpStatusCode;
    if (code === 404 || error?.name === "NotFound" || error?.Code === "NoSuchKey") return;
    throw error;
  }
}

export async function deletePrefix(prefix) {
  if (!prefix) return;
  const { client, bucket } = s3Client();
  let continuationToken;
  do {
    const listed = await client.send(new ListObjectsV2Command({
      Bucket: bucket,
      Prefix: prefix,
      ContinuationToken: continuationToken
    }));
    const keys = (listed.Contents || []).map((obj) => obj.Key).filter(Boolean);
    if (keys.length) {
      await client.send(new DeleteObjectsCommand({
        Bucket: bucket,
        Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true }
      }));
    }
    continuationToken = listed.IsTruncated ? listed.NextContinuationToken : undefined;
  } while (continuationToken);
}
