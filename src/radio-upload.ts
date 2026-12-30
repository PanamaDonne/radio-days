import { scrubSecrets } from "./secrets.ts";

export const UPLOAD_TIMEOUT_MS = 15_000;
export const UPLOAD_CONTENT_TYPE = "audio/pcm; rate=16000; channels=1; format=s16le";

export async function uploadUtterance(input: {
  endpoint: string;
  token: string;
  audio: Buffer;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<void> {
  const endpoint = httpsEndpoint(input.endpoint);
  if (input.token.trim().length === 0) {
    throw new Error("The audio upload failed.");
  }

  const fetchImpl = input.fetchImpl ?? fetch;
  const timeoutMs = input.timeoutMs ?? UPLOAD_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${input.token}`,
        "content-type": UPLOAD_CONTENT_TYPE,
      },
      body: new Uint8Array(input.audio),
      redirect: "manual",
      signal: controller.signal,
    });
    if (response.status < 200 || response.status >= 300) {
      throw new Error("The audio upload failed.");
    }
  } catch (error) {
    if (error instanceof Error && error.message === "The cloud endpoint must use HTTPS.") throw error;
    if (error instanceof Error) {
      error.message = scrubSecrets(error.message, [input.token]);
      if (error.stack !== undefined) error.stack = scrubSecrets(error.stack, [input.token]);
    }
    throw new Error("The audio upload failed.", { cause: error });
  } finally {
    clearTimeout(timer);
  }
}

function httpsEndpoint(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch (error) {
    throw new Error("The cloud endpoint must use HTTPS.", { cause: error });
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") {
    throw new Error("The cloud endpoint must use HTTPS.");
  }
  return url.toString();
}
