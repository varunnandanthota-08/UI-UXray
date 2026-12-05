# UI-UXray Evidence Extractor (Figma Development Plugin)

Standalone Figma Design development plugin that extracts structural metadata, component/variant definitions, auto-layout properties, typography, colors, prototype reactions, and PNG screen exports directly from an open Figma Design document without requiring the Figma REST API.

## Importing into Figma Desktop

1. Open **Figma Desktop** and open the target Figma Design file.
2. In the top menu, go to **Plugins → Development → Import plugin from manifest...**.
3. Select `figma-evidence-plugin/manifest.json` from this repository.
4. Run **Plugins → Development → UI-UXray Evidence Extractor**.
5. Click **Extract Evidence**, review the summary and any extraction limitations, and click **Download Evidence (.zip)** (or **Download JSON**).
6. In the UI-UXray Facilitator Portal (Submission Review Modal or Batch Evaluation), click **Upload Alternative Evidence** on the student's submission and select the downloaded `.zip` (or `.json`) package, then click **Regenerate AI Draft**.
