# Feedback, 2026-12-02

From feedback-2026-12-02-design-and-fetch.md: each item and what answers it.

| Feedback | Answered by |
|---|---|
| The repo card's Reveal in Finder and Open Terminal controls are text buttons. The design draws them as 32px icon buttons, and the worktree rows' Finder and Terminal controls as 28px icon buttons. Make them icon buttons as in the design, each with a tooltip and an accessible label that names the action. | R-67, R-69, T-051, T-052, T-053 |
| Settings and Legend in the header are text buttons. Make each an icon button: Settings a gear, as in the design, and Legend an icon of your choosing, such as an info circle. Each keeps a tooltip and an accessible label. | R-68, R-69, T-051, T-052, T-054 |
| The Theme setting has no preview. The design shows Light, Dark and System as three cards in a radio group, each with a swatch of what that theme looks like (System split between the light and dark swatches), and the chosen card ringed in the accent. Build it that way, with the swatch colours taken from the theme tokens. | R-70, T-051, T-055 |
| A fetch passes on only the user's unscoped `credential.helper`. A site-specific helper such as `credential.https://github.com.helper osxkeychain` is dropped, so a private HTTPS repo fails once a cached credential expires. Pass on every helper the user's own git config would use for that remote's URL. | R-71, T-056 |
| When a fetch fails because SSH can't use the user's key (for example "Permission denied (publickey)" with a key whose passphrase isn't in ssh-agent), the card shows the raw "fatal: Could not read from remote repository" line. Show a message that says SSH couldn't use the key and that adding it to ssh-agent fixes it. The app still never prompts for a passphrase. | R-72, T-057 |
