import ResearchWorkspace from "@/components/ResearchWorkspace";
import { demoModeEnabled } from "@/lib/demo-fixtures";

export const metadata = { title: "Sample research · Hunt", robots: { index: false } };

export default function SamplePage() {
  return <>
    {!demoModeEnabled() && <div className="demo-banner">
      Sample workspace · Fictional listings only · No live eBay requests &nbsp; <a href="/">Back to Hunt</a>
    </div>}
    <ResearchWorkspace sample accountId="sample" />
  </>;
}
