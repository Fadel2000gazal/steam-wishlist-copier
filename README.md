# Steam Wishlist Copier

> ## ⚠️ This whole extension is vibe coded
> I would rather it wasn't. But I'm not a programmer, I'm a complete beginner, and I wanted to fix this problem, so I did what I could: I used AI. **An AI (Claude) wrote all of the code and this page.** The ideas and decisions are mine.
>
> Expect mistakes, and please read the code before you rely on it.
>
> **If you're a real developer, please make this better.** Fix it, rewrite it, or build your own version from it. I'd be happy to see that.

A Chrome extension that copies all the games from one public Steam wishlist into yours.

## Why I made it
I wanted to copy a wishlist of 235 games from one Steam account to another. Steam has no button for that, and adding them one by one takes forever. So I tried to fix it myself.

## What it does
- Reads the whole wishlist, even a long one.
- Skips games you already own or already have on your wishlist, so you can run it again safely.
- Shows a list at the end: added, already there, owned, and not sold in your country.

It only adds games. It never removes any, and it never buys anything.

## How to install
It is not in the Chrome Web Store.
1. Open [Releases](https://github.com/Fadel2000gazal/steam-wishlist-copier/releases/latest), download `steam-wishlist-copier.zip` and unzip it.
2. In Chrome, open `chrome://extensions` and turn on **Developer mode**.
3. Press **Load unpacked** and choose the unzipped folder.

## How to use it
1. In Chrome, sign in to the Steam account that should **get** the games.
2. Make sure the other wishlist is public. In that account's privacy settings, set **My profile** and **Game details** to **Public**.
3. Click the extension, paste the wishlist link and press **Copy to my wishlist**.

It adds about one game every one or two seconds, so a big list takes a few minutes.

## Privacy
- It uses the Steam sign-in already in your browser. It never sees your password.
- To read the wishlist, it asks Steam for a temporary access token for your account and sends it only to Steam.
- It talks only to Steam's own websites. Nothing is sent to me or anyone else.
- **I'm over 18** is off at first. If you tick it, it tells Steam your answer in this browser, so Steam's age question also stops showing while you browse.

## Good to know
- It uses Steam web addresses that Valve does not document. They can change and break it.
- Use it at your own risk. It is not made by Valve or Steam.

## Open source: use it, change it, help
All of it is open source under the [MIT License](LICENSE). You don't need to ask me first. You can use it, copy it, change it and share it, even in your own projects.

Ways to help, big or small:
- **Found a mistake or have an idea?** Open an issue. Simple words are fine, I'm learning too.
- **Can code?** Send a pull request. Rewriting the AI's code properly is very welcome, even all of it.
- **Want to take it further?** Fork it and make your own version, for Firefox for example.

## Did the AI use your code?
AI learns from other people's code, and I can't always tell where something came from. If the AI used your code here and you don't like it, **just message me (open an issue) and I will take the project down or archive it.**

I vibe code a lot, but I'm trying to learn. I only post things that fix an inconvenience I had myself.

## Who made this
- **Code: 100% Claude**, an AI made by Anthropic. Claude also wrote this page.
- **Me:** the idea, the decisions and trying it on real wishlists.

GitHub shows my account on the files because they were uploaded from it.
