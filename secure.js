const utf8 = new TextEncoder();
const decode = new TextDecoder();
let origin = "";
let secret = "";
let attempt = "";
const storage = "soviff.secure.v2";
let boot = "",
  skew = 0;
const pending = "soviff.pending.v3";

function storageRead(key, local = false) {
  try {
    return JSON.parse(
      (local ? localStorage : sessionStorage).getItem(key) || "null",
    );
  } catch {
    return null;
  }
}

function storageWrite(key, value, local = false) {
  try {
    const store = local ? localStorage : sessionStorage;
    if (value) store.setItem(key, JSON.stringify(value));
    else store.removeItem(key);
  } catch {}
}

function parseInvitation(value) {
  let fragment = value;
  try {
    for (let n = 0; n < 2 && fragment.includes("%"); n++)
      fragment = decodeURIComponent(fragment);
    let url, key;
    if (fragment.startsWith("v3.")) {
      const parts = fragment.split(".");
      if (parts.length > 3) throw Error();
      key = parts[1];
      url =
        parts.length === 2
          ? location.origin
          : atob(parts[2].replace(/-/g, "+").replace(/_/g, "/"));
    } else {
      [url, key] = fragment.split("|");
    }
    if (
      !key ||
      !/^[a-zA-Z0-9_-]{43}$/.test(key) ||
      !url.startsWith("https://") ||
      new URL(url).origin !== url
    )
      throw Error();
    return { origin: url, secret: key };
  } catch {
    throw Error("invitation");
  }
}

export function deadline(ms, parent) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (parent?.aborted) cancel();
  else parent?.addEventListener("abort", cancel, { once: true });
  setTimeout(() => {
    parent?.removeEventListener("abort", cancel);
    cancel();
  }, ms);
  return controller.signal;
}

export async function hello() {
  const r = await fetch(origin + "/v2/hello", {
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    signal: deadline(14000),
  });
  if (!r.ok) throw Error("network");
  const info = await r.json();
  if (!info.boot || !Number.isFinite(info.time)) throw Error("network");
  boot = info.boot;
  skew = info.time - Date.now();
}

export function setup(fragment) {
  if (
    !globalThis.crypto?.subtle ||
    !window.isSecureContext ||
    !crypto.randomUUID
  )
    throw Error("unsupported");
  const waiting = storageRead(pending);
  if (fragment) {
    const next = parseInvitation(fragment);
    origin = next.origin;
    secret = next.secret;
    attempt = crypto.randomUUID();
    storageWrite(pending, null);
    storageWrite(storage, null);
    return { step: "pair" };
  }
  if (waiting?.until > Date.now()) {
    origin = waiting.origin;
    secret = waiting.secret;
    attempt = waiting.attempt;
    return { step: "finish", code: waiting.code };
  }
  storageWrite(pending, null);
  const saved = storageRead(storage) || storageRead(storage, true);
  if (!saved || (saved.until && Date.now() >= saved.until)) {
    storageWrite(storage, null);
    storageWrite(storage, null, true);
    throw Error("missing");
  }
  origin = saved.origin;
  secret = saved.secret;
  return { step: "reader" };
}

function iv(sequence) {
  const result = new Uint8Array(12);
  new DataView(result.buffer).setBigUint64(4, BigInt(sequence));
  return result;
}
async function envelope(endpoint, path, options) {
  const input = utf8.encode(secret);
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const material = await crypto.subtle.importKey("raw", input, "HKDF", false, [
    "deriveKey",
  ]);
  const key = await crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt,
      info: utf8.encode("Soviff Remote v2 " + origin + endpoint),
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  const content = JSON.stringify({
    path,
    attempt: path.startsWith("/v1/pair") ? attempt : undefined,
    boot,
    time: Date.now() + skew,
    post: options?.method === "POST",
    body: options?.body || "",
  });
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: iv(0) },
    key,
    utf8.encode(content),
  );
  const body = new Uint8Array(64 + encrypted.byteLength);
  body.set(new Uint8Array(await crypto.subtle.digest("SHA-256", input)));
  body.set(salt, 32);
  body.set(new Uint8Array(encrypted), 64);
  let seq = 0,
    inputSeq = 0;
  return {
    body,
    async input(data) {
      const nonce = iv(++inputSeq);
      nonce[0] = 1;
      return crypto.subtle.encrypt(
        { name: "AES-GCM", iv: nonce },
        key,
        utf8.encode(data),
      );
    },
    async open(data) {
      const raw = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: iv(++seq) },
        key,
        data,
      );
      return decode.decode(raw);
    },
  };
}

export async function remoteFetch(path, options = {}) {
  if (!secret) return new Response(null, { status: 401 });
  const endpoint = path === "/v1/commands" ? "/v2/action" : "/v2/box";
  const channel = await envelope(endpoint, path, options);
  const response = await fetch(origin + endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    signal: options.signal,
    body: channel.body,
  });
  if (response.status === 401) {
    const before = boot;
    await hello();
    if (boot !== before && options.method !== "POST" && !options.rechecked)
      return remoteFetch(path, { ...options, rechecked: true });
    if (boot === before) {
      for (const local of [false, true])
        if (storageRead(storage, local)?.secret === secret)
          storageWrite(storage, null, local);
      if (storageRead(pending)?.secret === secret) storageWrite(pending, null);
    }
  }
  if (!response.ok) return new Response(null, { status: response.status });
  const data = JSON.parse(await channel.open(await response.arrayBuffer()));
  if (data.key) {
    secret = data.key;
    if (path === "/v1/pair") {
      storageWrite(pending, {
        origin,
        secret,
        attempt,
        code: JSON.parse(data.body).code,
        until: Date.now() + 180000,
      });
    }
    if (path === "/v1/pair/finish") {
      const saved = {
        origin,
        secret,
        until: data.until ? data.until - skew : 0,
      };
      storageWrite(pending, null);
      storageWrite(storage, saved);
      storageWrite(storage, data.until ? saved : null, true);
    }
  }
  return new Response(data.body || null, { status: data.status });
}

export function remoteSocket(path) {
  const socket = new WebSocket("wss://" + new URL(origin).host + "/v2/stream");
  socket.binaryType = "arraybuffer";
  let writes = Promise.resolve();
  let size = 0;
  const stream = {
    onmessage: null,
    onclose: null,
    close: () => socket.close(),
    send(text) {
      if (
        socket.readyState !== WebSocket.OPEN ||
        size > 64 ||
        socket.bufferedAmount > 131072
      )
        return false;
      size++;
      writes = writes
        .then(async () => {
          const packet = await (await channel).input(text);
          if (socket.readyState === WebSocket.OPEN) socket.send(packet);
          size--;
        })
        .catch(() => socket.close());
      return true;
    },
  };
  const channel = envelope("/v2/stream", path);
  socket.onopen = async () => {
    try {
      socket.send((await channel).body);
    } catch {
      socket.close();
    }
  };
  let queue = Promise.resolve();
  let pending = 0;
  socket.onmessage = (event) => {
    if (++pending > 128) {
      socket.close();
      return;
    }
    queue = queue
      .then(async () => {
        const data = await (await channel).open(event.data);
        pending--;
        stream.onmessage?.({ data });
      })
      .catch(() => socket.close());
  };
  socket.onclose = () => queue.finally(() => stream.onclose?.());
  return stream;
}
