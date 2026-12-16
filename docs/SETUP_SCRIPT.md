# Project setup script

A project can put its own setup in `.tuska/setup.sh` (macOS, Linux) and/or `.tuska/setup.bat` (Windows). Tuska runs the one for the current platform in each new checkout, including the spare checkouts of the new-task pool, instead of the default dependency install. If the project needs `npm ci`, the script runs it itself.

It only runs for a project you have **trusted**: the "Trust this project" box in step 3 of the new-project wizard (ticked by default), or Settings → Git for an existing project. The script runs on your computer with your permissions, as an install script does, and it can change whenever the repository does. For an untrusted project it is ignored and the default install is done.

The script runs in the checkout's folder with the usual allow-listed environment (name anything else it needs in `TUSKA_ENV_PASSTHROUGH`, e.g. `UE_ROOT`) and a 20-minute limit. It gets:

| Variable | Meaning |
| --- | --- |
| `TUSKA_CHECKOUT` | The checkout being set up. |
| `TUSKA_PHASE` | `pool` for a spare checkout made ahead of time, `task` for one made for a task (or brought up to date after new commits arrived, so the script must be safe to run again). |
| `TUSKA_DONORS` | Other checkouts of the project that this same script set up successfully, the latest first, separated by `;` on Windows and `:` elsewhere. Empty if none. |

A donor is only a source to copy from. Whether a copy is valid (paths, timestamps) is for the script to decide, and it should fall back to doing the work itself. Donors may be in use, so tolerate files that cannot be read.

A non-zero exit shows as a failed install. Files the script modifies that are tracked by git are put back, and new untracked files are hidden from git, as for an install.
