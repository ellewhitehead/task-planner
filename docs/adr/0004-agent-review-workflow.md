# 0004. Agent review workflow

Status: accepted for the initial development phase by the technical stakeholder.

Use three separate agents for each work item: one implements the change, one reviews the code and one reviews compliance with the agreed requirements. The coordinating agent resolves findings, verifies the checks and commits each completed item to `main` using a Conventional Commit. Once an authorised remote exists, push completed items to `main`.

Direct commits and pushes to `main`, including to an authorised public remote, are a temporary exception to the branch and PR requirements in DEV-1 and REPO-3 during pre-deployment development. Before public publication, verify the privacy of the repository and its history and configure the remaining public-repository security controls in REPO-3. Before continuous deployment or production use, restore the protected-branch and PR workflow with mandatory CI checks and deployment protections specified in REPO-3 and CD-4. All other technical, testing and security obligations continue to apply throughout development.
