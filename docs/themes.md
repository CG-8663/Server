# Community themes

Anyone can send in an Omarchy theme. After a check by hand, it appears under **Settings → Appearance → Omarchy → Themes → From the community** on every My Own Data Center server. One tap downloads it and switches the desktop to it.

## Sending one in

1. Make the theme in a public GitHub repository. The theme sits at the top level:
   - `colors.toml`: required. Omarchy makes the colours for every app from it.
   - `backgrounds/`: one or more wallpapers (`.png`, `.jpg` or `.webp`).
   - `preview.png`: required. This is the picture on the Themes page.
   - Optional per-app files that Omarchy reads, such as `neovim.lua`, `btop.theme`, `hyprland.conf` and `waybar.css`.
   - `LICENSE` and a `README.md`.
2. Make a release with a tag, such as `v1.0.0`.
3. [Fill in the form](https://github.com/MyOwnDataCenter/server/issues/new?template=theme.yml).

[Cyan Sanctuary](https://github.com/shaggyrs6-netizen/omarchy-cyan-sanctuary-theme) by Lee Shand is a good example. It has only `colors.toml`, three wallpapers, a preview and an MIT licence.

## What gets a theme listed

- **It runs nothing.** A theme is settings and pictures. It must have no scripts and no `exec` / `exec-once` lines in `hyprland.conf`, and its `neovim.lua` must only choose a colour scheme. Config that starts programs gets a theme turned down, however good it looks.
- **It's yours to share.** The colours, the files and every wallpaper are yours, or under a licence that allows sharing. Say where the pictures come from.
- **It works.** `omarchy theme install <repository>` installs it, and switching to it and away from it leaves nothing broken.
- **It's a reasonable size.** Each file is under 30 MB and the whole theme is under 150 MB. In practice, a few wallpapers.
- **No links.** A theme with symbolic links in it isn't installed.

## How a listed theme is installed

Each listing in [`omarchyd/community-themes.json`](../omarchyd/community-themes.json) names the release tag **and the commit it pointed to when it was checked**. The server downloads that tag and compares its commit with the one checked. If someone moved the tag, the theme isn't installed. So changing the repository later doesn't change what people get.

A new version is a new tag, sent in again with the same form. It's checked the same way before the listing moves to it.

## For maintainers: listing a theme

1. Check out the tag and look at every file:
   ```
   git clone --depth 1 --branch <tag> <url> /tmp/theme
   cat /tmp/theme/.git/HEAD
   ```
   The last command prints the commit.
2. Check the rules above, especially that it runs nothing.
3. Add an entry to `omarchyd/community-themes.json` with:
   - `name`, `slug` (the folder name Omarchy gives it: the repository name without `omarchy-` and `-theme`), `author`, `url`, `tag`, `commit`, `license`, `mode`, `about` and `added`
   - `colors`, copied from its `colors.toml`, so the card shows them before it's downloaded
4. `npm test` checks the entry. Thank the person in the issue and link the pull request.
