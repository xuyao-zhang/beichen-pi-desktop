import { createRoot } from "react-dom/client";
import { WorkbenchDocumentPreview, type WorkbenchDocumentActions } from "../../../src/WorkbenchDocumentPreview";

const app = window as typeof window & { documentFixture: WorkbenchDocumentActions };
createRoot(document.getElementById("root")!).render(<WorkbenchDocumentPreview
  scopeKey="disposable-document-fixture" locale="en" source={{ path: "fixture.pdf" }} actions={app.documentFixture} />);
