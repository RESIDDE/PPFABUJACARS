// Prints a rendered element in a new window, carrying over the app's CSS
// (Tailwind + app styles) so the printout matches the on-screen preview.
export function printElement(el: HTMLElement, title: string) {
  const printWindow = window.open("", "_blank", "width=900,height=1200");
  if (!printWindow) {
    alert("Please allow pop-ups for this site to print reports.");
    return;
  }

  const css: string[] = [];
  Array.from(document.styleSheets).forEach((sheet) => {
    try {
      Array.from(sheet.cssRules || []).forEach((rule) => css.push(rule.cssText));
    } catch {
      // Cross-origin stylesheet: skip
    }
  });

  printWindow.document.write(`<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8" />
  <title>${title.replace(/</g, "&lt;")}</title>
  <style>
    :root {
      --background: 0 0% 100%;
      --foreground: 240 10% 3.9%;
      --card: 0 0% 100%;
      --card-foreground: 240 10% 3.9%;
      --muted: 240 4.8% 95.9%;
      --muted-foreground: 240 3.8% 46.1%;
      --border: 240 5.9% 90%;
      --primary: 270 76% 53%;
      --primary-foreground: 0 0% 100%;
      --radius: 1rem;
    }
    ${css.join("\n")}
    *, *::before, *::after { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 0;
      background: white;
      font-family: "Inter", system-ui, -apple-system, sans-serif;
      font-size: 11px;
      color: #0a0a0f;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .print-page { padding: 24px 32px; background: white; width: 100%; min-width: 800px; }
    .no-print { display: none !important; }
    tr { break-inside: avoid; }
    @media print { .print-page { padding: 20px 28px; } }
  </style>
</head>
<body>
  <div class="print-page">${el.innerHTML}</div>
  <script>
    window.onload = function () {
      setTimeout(function () { window.print(); window.close(); }, 700);
    };
  </script>
</body>
</html>`);
  printWindow.document.close();
}
