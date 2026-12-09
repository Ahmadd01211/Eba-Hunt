# Hunt research workspace design

Goal: a focused US listing-research tool for ordinary users. Keep existing filter behavior and deferred history scope.

Design: compact top bar and workspace title; left filter panel beside a larger result area on desktop, stacked on small screens. Quiet ivory/white surfaces, emerald primary action, clear type hierarchy, 44px controls and visible keyboard focus. Remove decorative sales claims. Sticky filter actions, optional advanced/saved controls. Search completion brings mobile users to results. Result tabs filter All/Matches/Needs review/Excluded locally. New Browse-only rows omit sales-history columns; historical evidence retains its labels. Show known seller and brand metadata, and explain failed/unresolved conditions.

Files: page.tsx, ResultTable.tsx, new workspace.css imported by layout, focused tests. Preserve backend contracts and saved settings. Validate tabs, evidence preservation, responsive overflow, form flows, production build and both local ports. Rebuild via tools/docker.ps1 only.


Implemented: compact product-research heading; two-column desktop workspace and stacked mobile flow; sticky filter actions; local result view buttons; known seller/brand metadata; Browse-only history columns suppressed; historical evidence retained; keyboard-scrollable tables, skip link and reduced-motion support. Current local Figma skills are readable but no Figma connector tools are exposed in this chat, so the design is implemented directly in the repository.

Validation in progress: 41 web unit tests and the existing 16 browser flows pass; production image build passed. Desktop screenshot review prompted a sidebar-height refinement to keep the CTA in the first viewport. Mobile overflow check passes. Final screenshots and rollout follow the last CSS rebuild.


Final verification: 41 web unit tests; 17 Playwright browser flows including primary CTA visibility; production Docker build and all-service health wait passed. Desktop screenshot at 1440x900 puts CTA bottom at 886px; mobile at 390px has no horizontal page overflow. Screenshots: work/workspace-desktop-final.png and work/workspace-mobile-final.png. Main page on port 3000 is updated. Temporary dev server was stopped. Skills on disk and in the current catalog: figma, figma-implement-design, figma-create-design-system-rules; no Figma MCP tools are exposed here, so no Figma-file fidelity claim is made.
