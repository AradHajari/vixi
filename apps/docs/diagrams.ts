// Blume draws ```mermaid blocks only in MDX. In Markdown they stay code, so this hands them to its element.
function draw() {
  for (const code of document.querySelectorAll<HTMLElement>('pre[data-language="mermaid"]')) {
    const diagram = document.createElement("blume-mermaid");
    diagram.className = "not-prose";
    diagram.dataset.source = code.textContent;
    (code.closest("[data-blume-code]") ?? code).replaceWith(diagram);
  }
}

document.addEventListener("astro:page-load", draw);
draw();
