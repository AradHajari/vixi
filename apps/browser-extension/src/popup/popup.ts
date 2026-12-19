import { renderHeader, renderStatus, watchStatus } from "../shared/ui";

const root = document.getElementById("status")!;
const header = document.getElementById("header")!;
watchStatus((s) => {
  renderHeader(header, s);
  renderStatus(root, s);
});
