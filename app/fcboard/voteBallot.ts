import "./voteBallot.css";

type Localization = { language: string; strings: Record<string, string> };
type Ballot = {
  topic: string;
  options: string[];
  multiple: boolean;
  accepting: boolean;
  selection: number[];
};

export const mountBallot = (
  document: Document,
  locale: Localization,
  fetchBallot: typeof fetch,
  pathname: string,
) => {
  const ui = locale.strings;
  document.documentElement.lang = locale.language;
  document.title = ui.voteTitle;
  const card = document.querySelector("main")!;
  const title = document.createElement("h1");
  const form = document.createElement("form");
  const options = document.createElement("fieldset");
  const legend = document.createElement("legend");
  const submit = document.createElement("button");
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  title.textContent = ui.connecting;
  submit.textContent = ui.submit;
  submit.disabled = true;
  options.append(legend);
  form.append(options, submit);
  card.append(title, form, status);
  form.hidden = true;
  const root = pathname.replace(/\/$/, "");
  let ballot: Ballot | undefined;
  let busy = false;

  const request = async (path: string, init?: RequestInit): Promise<Ballot> => {
    const response = await fetchBallot(root + path, init);
    if (!response.ok) {
      throw new Error(ui.requestFailed);
    }
    return response.json();
  };

  const enableControls = () => {
    options.disabled = busy || !ballot?.accepting;
    submit.disabled = options.disabled || !form.querySelector("input:checked");
  };

  const load = async () => {
    try {
      ballot = await request("/api");
      title.textContent = ballot.topic;
      legend.textContent = ballot.multiple ? ui.multiple : ui.single;
      options.replaceChildren(legend);
      ballot.options.forEach((label, index) => {
        const item = document.createElement("label");
        const input = document.createElement("input");
        input.type = ballot!.multiple ? "checkbox" : "radio";
        input.name = "choice";
        input.value = String(index);
        input.checked = ballot!.selection.includes(index);
        item.append(input, document.createTextNode(label));
        options.append(item);
      });
      form.hidden = false;
      status.textContent = ballot.accepting ? "" : ui.ended;
      enableControls();
    } catch {
      title.textContent = ui.voteTitle;
      const retry = document.createElement("button");
      retry.type = "button";
      retry.textContent = ui.retry;
      retry.onclick = () => {
        status.textContent = "";
        void load();
      };
      status.replaceChildren(
        document.createTextNode(`${ui.requestFailed} `),
        retry,
      );
    }
  };

  form.addEventListener("change", enableControls);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy || !ballot?.accepting) {
      return;
    }
    const choices = Array.from(
      form.querySelectorAll<HTMLInputElement>("input:checked"),
      (input) => Number(input.value),
    );
    if (!choices.length) {
      return;
    }
    busy = true;
    enableControls();
    status.textContent = ui.submitting;
    try {
      ballot = await request("/vote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ choices }),
      });
      status.textContent = ui.submitted;
    } catch {
      const current = await request("/api").catch(() => undefined);
      ballot = current ?? ballot;
      status.textContent =
        current?.accepting === false ? ui.ended : ui.requestFailed;
    } finally {
      busy = false;
      enableControls();
    }
  });

  void load();
};

const localization = document.querySelector("#fcboard-localization");
if (localization && document.querySelector("main")) {
  mountBallot(
    document,
    JSON.parse(localization.textContent!) as Localization,
    window.fetch.bind(window),
    window.location.pathname,
  );
}
