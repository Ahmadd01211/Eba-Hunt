# Hunt repository instructions


## Local Docker rebuilds

Use `powershell -NoProfile -File .\tools\docker.ps1 -Action Build` for full local Hunt rebuilds. It loads .env, reuses the existing private collector token, builds the shared stable image tags, waits for healthy services and cleans older unreferenced Hunt images. Do not use global image/system/volume prune or force-delete images. `-Action Preview` previews project-scoped cleanup. Preserve user credentials and database volumes.
