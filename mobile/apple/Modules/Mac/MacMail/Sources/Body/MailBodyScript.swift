/// The app's own script in the page of a message. It tells how tall the page is, makes a wide message fit, names the
/// address of a link in its tooltip, and gives text the colour of the page where the sender's would not be readable:
/// the server drops the backgrounds of a message and keeps its text colours, and the app has a dark appearance.
enum MailBodyScript {

    static let handler = "layout"

    static let source = """
    (() => {
      const message = document.getElementById("message");
      if (!message) return;
      const smallest = 0.6;
      for (const link of message.querySelectorAll("a[href]")) {
        // A title of the sender could name another address than the link has.
        for (const element of link.querySelectorAll("[title]")) element.removeAttribute("title");
        link.title = link.href;
      }

      const parts = (color) => (color.match(/[\\d.]+/g) || []).map(Number);
      const luminance = (rgb) => {
        const [r, g, b] = rgb.map((value) => {
          const part = value / 255;
          return part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const colored = [...message.querySelectorAll("[style*='color'],font[color]")]
        .map((element) => [element, element.style.color]);
      const makeReadable = () => {
        const page = luminance(parts(getComputedStyle(document.body).backgroundColor).slice(0, 3));
        for (const [element, color] of colored) {
          element.style.color = color;
          const own = parts(getComputedStyle(element).color);
          const text = luminance(own.slice(0, 3));
          const contrast = (Math.max(page, text) + 0.05) / (Math.min(page, text) + 0.05);
          if (contrast < 3 || own[3] < 0.4) element.style.color = element.tagName === "A" ? "var(--link)" : "inherit";
        }
      };

      let sent = "";
      const report = () => {
        message.style.zoom = 1;
        const room = document.documentElement.clientWidth;
        const scale = message.scrollWidth > room ? Math.max(room / message.scrollWidth, smallest) : 1;
        message.style.zoom = scale;
        const height = Math.ceil(message.getBoundingClientRect().height);
        const isWide = message.scrollWidth * scale > room + 1;
        const layout = JSON.stringify([height, isWide]);
        if (layout === sent || room === 0) return;
        sent = layout;
        webkit.messageHandlers.layout.postMessage({ height, isWide });
      };
      makeReadable();
      matchMedia("(prefers-color-scheme: dark)").addEventListener("change", makeReadable);
      new ResizeObserver(report).observe(document.body);
      new ResizeObserver(report).observe(message);
      for (const image of message.querySelectorAll("img")) {
        image.addEventListener("load", report);
        image.addEventListener("error", () => { image.style.display = "none"; });
      }
      report();
    })();
    """
}
