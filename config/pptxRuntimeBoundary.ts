/** pptxviewjs 1.1.9's async utility must not replace the browser FileReader. */
export const isolatePptxFileReader = (code: string) => {
  const assignment = "window.FileReader = FileReader;";
  if (code.split(assignment).length !== 2) {
    throw new Error("The installed PPTX FileReader assignment changed");
  }
  return code.replace(assignment, "");
};
