## Running on macOS

Tuska is not signed with an Apple developer certificate, so the first time you open it macOS says it could not verify the app and offers **Move to Bin**. First drag Tuska into Applications, then use either of these (needed again after each update):

**Using System Settings**

1. Open Tuska, and press **Done** on the warning (not **Move to Bin**).
2. Open **System Settings > Privacy & Security** and scroll down to **Security**.
3. Next to the message about Tuska, press **Open Anyway**, then confirm.

**Using Terminal**

```sh
xattr -dr com.apple.quarantine /Applications/Tuska.app
```

Then open Tuska as usual.
