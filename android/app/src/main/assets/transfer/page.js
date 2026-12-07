import { fileTransferMessages, pageLanguage } from "./pageLanguage.js";

const text = pageLanguage(fileTransferMessages);
const send = document.getElementById("send");
const action = document.getElementById("upload");
const pickers = document.getElementById("pickers");
const statusText = document.querySelector('[role="status"]');
const progress = document.querySelector("progress");
const list = document.querySelector("ul");

document.title = document.querySelector("h1").textContent = text.title;
action.textContent = text.upload;
progress.setAttribute("aria-label", text.upload);
statusText.textContent = text.connecting;

const request = async (path, options) => {
  const response = await fetch(path, options);
  if (!response.ok) {
    throw new Error("Transfer rejected");
  }
  return response.json();
};

const select = (open) => {
  pickers.hidden = !open;
  action.setAttribute("aria-expanded", String(open));
};

const upload = async (files) => {
  if (!files.length || action.disabled) {
    return;
  }
  action.disabled = true;
  select(false);
  progress.hidden = true;
  statusText.textContent = text.waiting;
  try {
    const { id } = await request("offer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        files.map(({ name, size, type }) => ({ name, size, type })),
      ),
    });
    const deadline = Date.now() + 90000;
    while (true) {
      const { status } = await request(`status/${id}`);
      if (status === "accepted") {
        break;
      }
      if (status === "cancelled" || Date.now() >= deadline) {
        statusText.textContent = text.rejected;
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 600));
    }
    progress.hidden = false;
    progress.max = files.length;
    progress.value = 0;
    for (const [index, file] of files.entries()) {
      statusText.textContent = file.name;
      await request(`upload/${id}/${index}`, { method: "PUT", body: file });
      progress.value = index + 1;
    }
    statusText.textContent = text.done;
  } catch {
    progress.hidden = true;
    statusText.textContent = text.failed;
  } finally {
    action.disabled = false;
  }
};

action.onclick = () => select(pickers.hidden);

for (const [label, accept, capture] of [
  [text.gallery, "image/*,video/*", ""],
  [text.camera, "image/*", "environment"],
  [text.browse, "", ""],
]) {
  const button = document.createElement("button");
  const input = document.createElement("input");
  input.type = "file";
  input.accept = accept;
  input.multiple = !capture;
  input.hidden = true;
  if (capture) {
    input.setAttribute("capture", capture);
  }
  input.onchange = () => {
    const files = Array.from(input.files || []);
    input.value = "";
    void upload(files);
  };
  button.type = "button";
  button.textContent = label;
  button.onclick = () => input.click();
  pickers.append(button, input);
}

void request("files")
  .then(({ receive, files }) => {
    send.hidden = !receive;
    statusText.textContent = receive ? text.ready : text.choose;
    const number = new Intl.NumberFormat(document.documentElement.lang, {
      style: "unit",
      unit: "kilobyte",
      maximumFractionDigits: 1,
    });
    files.forEach(({ name, size }, index) => {
      const row = document.createElement("li");
      const link = document.createElement("a");
      const filename = document.createElement("span");
      const filesize = document.createElement("span");
      link.href = `download/${index}`;
      link.download = name;
      filename.className = "name";
      filename.dir = "auto";
      filename.textContent = name;
      filesize.className = "size";
      filesize.textContent = number.format(size / 1000);
      link.append(filename, filesize);
      row.append(link);
      list.append(row);
    });
  })
  .catch(() => {
    statusText.textContent = text.failed;
  });
