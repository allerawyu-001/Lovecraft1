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
import { env } from "./security.mjs";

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
    throw new Error("Invalid B2_ENDPOINT configuration.");
  }
  if (parsed.protocol !== "https:" || PRIVATE_HOST.test(parsed.hostname)) {
    throw new Error("B2_ENDPOINT must be a public HTTPS endpoint.");
  }
  return parsed.origin;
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
  const { client, bucket } = s3Client();
  const command = new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    ContentType: contentType
  });
  const url = await getSignedUrl(client, command, { expiresIn });
  return { url, headers: { "Content-Type": contentType }, expiresIn };
}

export async function presignGet({ key, expiresIn = 600, responseContentType }) {
  const { client, bucket } = s3Client();
  const command = new GetObjectCommand({
    Bucket: bucket,
    Key: key,
    ...(responseContentType ? { ResponseContentType: responseContentType } : {})
  });
  return getSignedUrl(client, command, { expiresIn });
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
    throw error;
  }
}

export async function getObjectBytes(key, maxBytes) {
  const { client, bucket } = s3Client();
  const out = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  if (typeof out.ContentLength === "number" && maxBytes && out.ContentLength > maxBytes) {
    throw new Error("Object exceeds maximum allowed size.");
  }
  const arr = await out.Body.transformToByteArray();
  const buf = Buffer.from(arr);
  if (maxBytes && buf.length > maxBytes) {
    throw new Error("Object exceeds maximum allowed size.");
  }
  return buf;
}

export async function putObjectBytes({ key, bytes, contentType, cacheControl = "private, no-store" }) {
  const { client, bucket } = s3Client();
  await client.send(new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: bytes,
    ContentType: contentType,
    CacheControl: cacheControl
  }));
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
