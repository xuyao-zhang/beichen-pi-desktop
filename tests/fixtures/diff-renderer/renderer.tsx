import { createRoot } from "react-dom/client";
import { WorkbenchDiff } from "../../../src/WorkbenchDiff";
import { reviewText } from "../../../src/reviewCopy";
import "../../../src/workbench.css";
import "../../../src/review.css";

const project = new URL(location.href).searchParams.get("cwd") ?? "";
const ignore = () => {};
createRoot(document.querySelector("#root")!).render(
  <main className="workbench-shell" data-workbench-tone="charcoal">
    <WorkbenchDiff cwd={project} active busy={false} revision={0} text={reviewText("en")} onChanged={ignore} onReview={ignore} />
  </main>,
);
