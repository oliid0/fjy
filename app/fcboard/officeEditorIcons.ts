const icons = import.meta.glob<string>("./office-icons/editor/*.svg", {
  eager: true,
  import: "default",
  query: "?url",
});

export const officeEditorIcon = (name: string) =>
  icons[`./office-icons/editor/${name}.svg`];
