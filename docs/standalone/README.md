# Leaving Galascribe and keeping your site

Your site lives in a GitHub repository that you own. If you stop using
Galascribe, you can keep that repository building and publishing the same site
by itself, on GitHub Pages, with no connection to Galascribe.

This page says what you keep, what stops working, what to save first, and the
steps. Read "What stops working" before you start. Leaving is one-way: a site
that has left cannot be connected to Galascribe again. To come back you would
import the repository as a new site, and the data listed under "Save this first"
would not come with it.

## What you keep

- Every post and page, your images, your audio and your settings. They are files
  in your repository.
- Your site's address, including a custom domain (one step below sets the domain
  again).
- Your theme, colours and layout.
- Search, tags, archive, author pages, RSS and Atom feeds, the sitemap,
  `llms.txt`, the 404 page, light and dark appearance.
- Listen (the audio already made for your posts keeps playing).
- Video blocks that point at YouTube or Vimeo.
- Your own analytics and the consent banner, if you turned analytics on.
- Redirects from renamed posts and renamed authors.
- The full history of your writing, in git.

## What stops working

### For your readers

| Feature                                     | After you leave                                                                                                            |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Likes and reactions                         | Removed from every page. Existing counts are not shown.                                                                    |
| Comments                                    | Removed from every page. Existing comments are not shown and cannot be exported.                                           |
| Following an author, and the Following feed | Removed.                                                                                                                   |
| Newsletter signup                           | Removed. Nobody new can subscribe on your site.                                                                            |
| Newsletter emails                           | No more are sent. Your subscribers hear nothing further unless you export the list and write to them from another service. |
| Contact form                                | The Contact page is removed and its address shows "Page not found". Links to it from elsewhere break.                      |
| Polls                                       | The question and options still show, as a plain list. Readers cannot vote and results are not shown.                       |
| "Made with Galascribe" footer link          | Removed.                                                                                                                   |

### For you

| Tool                                                                                  | After you leave                                                                                                                                           |
| ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The Galascribe editor and preview                                                     | Gone. You write Markdown files in `content/` and push them with git, or edit them on github.com.                                                          |
| Publish button, review and approval                                                   | Gone. Every push to your main branch publishes. Nothing checks a change before it goes live.                                                              |
| Scheduled posts                                                                       | A post dated for the future goes live at the next daily rebuild on or after its day (UTC), not at a time you pick.                                        |
| The warning before a publish that would remove pages                                  | Gone. A push that deletes posts removes them from the site.                                                                                               |
| History, undo and restore                                                             | Gone from the screen. Git history still has every version.                                                                                                |
| Subscribers, followers and messages screens                                           | Gone.                                                                                                                                                     |
| Newsletter sending, sequences and referrals                                           | Gone.                                                                                                                                                     |
| Interview and "Make a video"                                                          | Gone.                                                                                                                                                     |
| Sending posts to dev.to, WordPress, Ghost, Bluesky, Mastodon, Telegram, Discord and X | Gone. Copies already sent stay where they are.                                                                                                            |
| Webhooks                                                                              | No more are sent.                                                                                                                                         |
| Telling search engines about a new post (IndexNow)                                    | Stops. Your sitemap is still published, so search engines find posts by themselves, more slowly.                                                          |
| Teammates, roles and your plan                                                        | End with the site. Access to the repository is whatever you set on GitHub.                                                                                |
| Automatic updates to the build tools                                                  | Stop. Your site keeps building with the version you pin. Fixes and new features in later versions may not reach your site: see "Writing after you leave". |

Each time your site builds after you leave, the run summary on GitHub lists the
features in your settings that were switched off, so you can see exactly what
this site no longer has.

## Save this first

These live only on Galascribe. Once the site is retired you cannot get them.

1. **Newsletter subscribers.** Open Subscribers and choose `Export CSV`.
2. **Contact messages.** Open the Messages section and choose `Export CSV`. The
   export holds at most 10,000 messages, and messages older than 180 days have
   already been deleted.
3. **Videos you made with "Make a video".** Download the ones you want. They
   expire 30 days after they were made.

Likes, comments, follows and poll votes cannot be exported.

## Steps

You need to be able to change settings on the repository on GitHub.

### 1. Retire the site in Galascribe

In Galascribe open the site, then Settings, Advanced, Danger zone, and choose
`Retire site…`. Retiring is final. Your published site stays up and nothing in
your repository is deleted. Retiring also removes your custom domain from the
repository's GitHub Pages settings; step 4 puts it back.

### 2. Swap the workflow file

In your repository:

1. Delete `.github/workflows/gala-publish-v2.yml`.
2. Add [`standalone-publish.yml`](standalone-publish.yml) from this folder as
   `.github/workflows/standalone-publish.yml`.

If your main branch is not called `main`, change the branch name near the top of
the file.

Do not push yet if you can avoid it: finish steps 3 and 4 first, or the first
run is refused and you start it again by hand.

### 3. Allow your main branch to deploy

Galascribe set your repository so that only its own publish branches may deploy
the site. Until you change that, GitHub refuses the deploy with "Branch is not
allowed to deploy to github-pages due to environment protection rules".

On GitHub open the repository, then Settings, Environments, `github-pages`.
Under "Deployment branches and tags" add your main branch (`main`). You can
remove the `gala/publish/*` entry.

### 4. Set your custom domain again

Skip this if your site uses a `github.io` address.

On GitHub open Settings, Pages, enter your domain under "Custom domain" and
save. Your DNS records do not change. Check that "Build and deployment" shows
the source "GitHub Actions".

### 5. Publish

Push the change from step 2, or open the Actions tab, choose "Build and deploy
this site" and run it. When it finishes, open your site and check a post. Open
the run and read "What this site no longer has" in its summary.

### 6. Tidy up (optional)

- Remove the Galascribe GitHub App from the repository: on GitHub, Settings,
  GitHub Apps (or Applications), Galascribe, Configure.
- Delete leftover branches whose names start with `gala/publish/` or
  `gala/candidate/`.
- Read your Privacy and Terms pages (`gala/theme-pages/privacy.md` and
  `terms.md`). The closing section that Galascribe added to both pages is gone;
  what remains is your own text, and it should describe the site as it is now.
- Remove links to your Contact page from your posts and navigation.

## Writing after you leave

- A post is one Markdown file in `content/`. Copy the settings block at the top
  of an existing post, give the new post its own `id`, `slug`, title and dates,
  and push.
- The site rebuilds on every push to your main branch, and once a day so that a
  future-dated post goes live on its day. GitHub pauses the daily run in a
  repository with no activity for 60 days; a push starts it again. Delete the
  `schedule` lines from the workflow file if you never date posts ahead.
- A build that fails leaves your live site as it was. Open the failed run on the
  Actions tab to read why.
- The workflow file names one exact version of the build tools, twice. Your site
  keeps building with that version for as long as you leave it there.
- Moving to a newer version is not guaranteed to work. Your repository has a
  lock file, `gala.lock.json`, that records the theme and tool versions
  Galascribe last set, and nothing updates it after you leave. A newer release
  of `rathnasgala2/publish` builds your site only while it still accepts those
  versions. To try one, replace both commit values with the release you want; if
  the build is refused with a `LOCK_` error, put the old values back.
- The build tools, the template and the themes are open source (Apache-2.0). For
  a site that depends on nobody else's repository, fork `rathnasgala2/publish`
  and point the workflow file at your fork.

## If a build is refused

A refused build deploys nothing; your live site stays as it was. The reason is
in the failed run on the Actions tab.

- **"Branch is not allowed to deploy to github-pages".** Step 3 was missed. Add
  your main branch to the `github-pages` environment and run the workflow again.
- **`STANDALONE_TEMPLATE_UNSUPPORTED`.** The version of the build tools named in
  your workflow file is older than the standalone build. Replace both commit
  values in the file with a newer release of `rathnasgala2/publish`.
- **`STANDALONE_OUTPUT_NOT_CLEAN`.** The build produced a page that still
  carried a Galascribe reader feature, so it stopped instead of publishing it.
  This is a fault in the build tools, not in your writing. Move to a newer
  release of `rathnasgala2/publish`; if it persists, open an issue on that
  repository with the paths the run lists.
- **Any other failure** names the file and the rule it broke, most often the
  settings block at the top of a post. Fix the file and push again.

## What this does not do

- It does not move your site off GitHub Pages. A site that Galascribe published
  somewhere else needs its own deploy step.
- It does not bring back any of the features above with another service. You can
  add your own, for example a link to a newsletter signup page you run: set
  `newsletter` in `gala/publication.json` to the link form.
