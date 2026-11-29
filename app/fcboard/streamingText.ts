/** Read only complete JSON string tokens; a split escape never leaks into speech. */
export const jsonTextPrefix = (input: string): string | undefined => {
  const prefix =
    /^\s*\{\s*(?:"action"\s*:\s*"text"\s*,\s*)?"text"\s*:\s*"/.exec(input);
  if (!prefix) {
    return;
  }
  const start = prefix[0].length;
  let end = start;
  while (end < input.length) {
    const char = input[end];
    if (char === '"') {
      break;
    }
    if (char === "\\") {
      if (end + 1 >= input.length) {
        break;
      }
      const size = input[end + 1] === "u" ? 6 : 2;
      if (end + size > input.length) {
        break;
      }
      end += size;
    } else {
      end++;
    }
  }
  try {
    const text = JSON.parse(`"${input.slice(start, end)}"`) as string;
    return /[\uD800-\uDBFF]$/.test(text) ? text.slice(0, -1) : text;
  } catch {}
};
