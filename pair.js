import { setup, hello, remoteFetch, deadline } from "./secure.js";

let fragment = location.hash.slice(1);
history.replaceState(null, "", "/");
window.addEventListener("hashchange", () => {
  if (location.hash) location.reload();
});
const ru = navigator.language.startsWith("ru");
const t = (en, localized) => (ru ? localized : en);
document.documentElement.lang = ru ? "ru" : "en";
const code = document.querySelector("output");
const status = document.querySelector("main p");
const retry = document.querySelector("#retry");
const manual = document.querySelector("#manual");
const input = document.querySelector("#link");
const submit = document.querySelector("#connect");
manual.querySelector("label").textContent = t(
  "Or paste the pairing link copied from Soviff on your computer.",
  "Или вставьте ссылку для подключения, скопированную в Soviff на компьютере.",
);
submit.textContent = t("Connect", "Подключиться");
input.oninput = () => {
  submit.disabled = !input.value.trim();
};
submit.onclick = () => {
  const text = input.value.trim();
  input.value = "";
  submit.disabled = true;
  try {
    const link = new URL(text);
    if (
      link.origin !== location.origin ||
      link.pathname !== "/" ||
      !link.hash ||
      link.search ||
      link.username ||
      link.password
    )
      throw Error();
    fragment = link.hash.slice(1);
    step = "setup";
    connect();
  } catch {
    fail("invitation");
  }
};
const messages = {
  invitation: t(
    "The QR link is incomplete. Scan it with the phone camera and open in Safari or Chrome.",
    "В ссылке не хватает данных. Сканируйте QR штатной камерой и откройте ссылку в Safari или Chrome.",
  ),
  missing: t(
    "Disconnected. The browser has no pairing link or saved session. Scan a new QR code.",
    "Нет подключения. Браузер открыл страницу без ссылки для подключения и сохранённого сеанса. Отсканируйте новый QR-код.",
  ),
  rejected: t(
    "This QR code has expired or was already scanned. Generate a new code in Soviff.",
    "Срок действия QR-кода истёк или его уже сканировали. Создайте новый код в Soviff.",
  ),
  ended: t(
    "Pairing was cancelled or timed out. Request a new QR code.",
    "Подключение отменено или истекло время подтверждения. Запросите новый QR-код.",
  ),
  denied: t(
    "Disconnected. Access expired or was revoked. Pair again in Soviff.",
    "Нет подключения. Доступ отозван или срок сеанса истёк. Подключитесь заново в Soviff.",
  ),
  unsupported: t(
    "Update your browser and open the link in Safari or Chrome.",
    "Обновите браузер и откройте ссылку в Safari или Chrome.",
  ),
  client: t(
    "Paired, but the interface failed to load. Retry without scanning again.",
    "Устройство подключено, но интерфейс не загрузился. Повторите без нового QR-кода.",
  ),
  network: t(
    "Cannot reach Soviff. Check the network and that the computer is awake.",
    "Не удаётся связаться с Soviff. Проверьте сеть и убедитесь, что компьютер не спит.",
  ),
  limit: t(
    "Too many attempts. Wait a minute before retrying.",
    "Слишком много попыток. Повторите через минуту.",
  ),
};
retry.textContent = t("Retry", "Повторить");
let step = "setup",
  running = false;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function fail(reason) {
  const again = ["network", "client", "limit"].includes(reason);
  if (!again) code.textContent = "";
  status.textContent = messages[reason];
  retry.hidden = !again;
  manual.hidden = ![
    "missing",
    "invitation",
    "rejected",
    "ended",
    "denied",
  ].includes(reason);
}
async function post(path) {
  const response = await remoteFetch("/v1/pair" + path, {
    method: "POST",
    cache: "no-store",
    signal: deadline(14000),
  });
  if (response.status === 429) throw Error("limit");
  if ([401, 403].includes(response.status))
    throw Error(path ? "ended" : "rejected");
  if (!response.ok) throw Error("network");
  return response;
}
async function connect() {
  if (running) return;
  running = true;
  manual.hidden = true;
  retry.hidden = true;
  try {
    if (step === "setup") {
      const state = setup(fragment);
      fragment = "";
      step = state.step;
      code.textContent = state.code || "";
    }
    status.textContent = t("Connecting…", "Подключение…");
    await hello();
    if (step === "pair") {
      let response;
      for (let n = 0; n < 3; n++) {
        try {
          response = await post("");
          break;
        } catch (e) {
          if (n === 2 || ["rejected", "limit"].includes(e.message)) throw e;
          status.textContent = t("Reconnecting…", "Восстанавливаем связь…");
          await delay(800 * (n + 1));
        }
      }
      code.textContent = (await response.json()).code;
      step = "finish";
    }
    if (step === "finish") {
      let retries = 0;
      for (;;) {
        status.textContent = t(
          "Check the code and approve this connection in Soviff on your computer.",
          "Сверьте код и подтвердите подключение в Soviff на компьютере.",
        );
        await delay(1200);
        try {
          const response = await post("/finish");
          if (response.status === 200) {
            step = "reader";
            break;
          }
          retries = 0;
        } catch (error) {
          if (["ended", "limit"].includes(error.message) || ++retries > 3)
            throw error;
          status.textContent = t("Reconnecting…", "Восстанавливаем связь…");
          await delay(750 * retries);
        }
      }
    }
    code.textContent = "";
    status.textContent = t("Opening Soviff…", "Открываем Soviff…");
    try {
      const { mount } = await import("/reader.js");
      mount(() => fail("denied"));
    } catch {
      fail("client");
    }
  } catch (error) {
    fail(
      Object.hasOwn(messages, error.message)
        ? error.message
        : error.name === "NotSupportedError"
          ? "unsupported"
          : "network",
    );
  } finally {
    running = false;
  }
}
retry.onclick = () => {
  if (step === "reader") location.reload();
  else connect();
};
window.addEventListener("online", () => {
  if (!retry.hidden) connect();
});
connect();
