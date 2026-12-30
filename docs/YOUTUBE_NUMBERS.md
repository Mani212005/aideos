# YouTube numbers

AIDeos can keep the views, retention and click rate of each published film next to the film.
You connect your channel once, read-only. aideos can never upload, change or delete anything, and never sees revenue.

## Use

```bash
aideos youtube connect --client ~/Downloads/client_secret_....json   # the file is needed the first time only
aideos youtube link my-film https://youtu.be/VIDEO_ID --published 2026-12-01
aideos youtube numbers            # every linked film
aideos youtube numbers my-film --json
aideos youtube refresh            # read new numbers
aideos youtube status
aideos youtube disconnect         # cancels the sign-in at Google and deletes it here
```

In the Studio, open Test swim or Export and select Link YouTube video for the same numbers and retention curve over the length of the film.

The numbers live in `videos/<film>/youtube.json`, which is never in git. A number that YouTube did not give stays empty. It is never shown as zero.

## Where each number comes from

| Number | Official source |
| --- | --- |
| Views, average time watched, average share watched | YouTube Analytics API: `views`, `averageViewDuration`, `averageViewPercentage` |
| Retention curve (100 points) | YouTube Analytics API: `audienceWatchRatio` by `elapsedVideoTimeRatio` |
| Thumbnail showings and click rate | YouTube Reporting API: the daily `channel_reach_basic_a1` file |

Click rate over several days is weighted by how often the thumbnail was shown each day.

## Connect your channel

It is free, and nothing is published. Use the Google account that owns the channel.

1. Open [Google's page for personal apps](https://console.cloud.google.com/auth/overview/personal). Choose the application type **Desktop app**, accept the terms and press **Continue**.
2. In the window **OAuth client created**, press **Download JSON**. Google shows this file only once.
3. Open [Turn on the YouTube services](https://console.cloud.google.com/flows/enableapi?apiid=youtube.googleapis.com,youtubeanalytics.googleapis.com,youtubereporting.googleapis.com), choose the project from step 1 (Google calls it `personal-mode-app`) and press **Enable**.
4. In the Studio, open Settings (the gear icon in the header), press **Choose app file** under YouTube channel, and pick that file.
5. Press **Connect YouTube**, sign in on Google's page, choose your channel and leave both boxes ticked.

You can delete the downloaded file afterwards.

**When personal mode does not work** (for example `client_user_mismatch`, when another account created the app), use test mode in a new project:

- On the [overview page](https://console.cloud.google.com/auth/overview), press **Get started** and choose **External**. Do not press **Publish app**.
- Under [Audience](https://console.cloud.google.com/auth/audience), add your own address as a test user.
- Under [Clients](https://console.cloud.google.com/auth/clients), press **Create client**, choose **Desktop app** and download the JSON file.
- Google ends a test-mode sign-in after 7 days. Press **Connect YouTube** again when the Studio asks; the app file and all numbers stay. Personal mode does not have this limit ([Google's own page](https://support.google.com/cloud/answer/15549945)).

## How the sign-in works

- It is Google's official sign-in for desktop apps: your own browser, an answer address on `127.0.0.1`, PKCE and a state check.
- aideos asks for exactly two permissions, `youtube.readonly` and `yt-analytics.readonly`. More or fewer is refused.
- The sign-in is kept in the macOS Keychain and nowhere else, so connecting works on a Mac only. Linux and Windows are refused. It is never in a file, the repository, a film or a log. Programs that run under your own user account can still ask the Keychain for it, as with other command line tools.
- For tests only: `AIDEOS_YOUTUBE_TEST_SERVER` points everything at a stand-in Google on this machine (`backend/testSupport/fakeGoogle.ts`), and `AIDEOS_SECRETS_DIR` names the folder for its sample sign-in. Neither keeps a sign-in without the other, so a real one can never land in a file.

## Good to know

1. The first refresh asks YouTube to start the daily click-rate file. It is a setting of the reporting service and changes nothing viewers can see.
2. YouTube then needs up to 48 hours for the first file. It deletes each file after 60 days (the first ones, about the days before you connected, after 30), so refresh at least once a month. Days already read are kept here.
3. The samples in `backend/testSupport/fixtures/youtube/` were written from Google's documentation. They were not recorded from a real account. Compare the first real answers with them, by column names and units only: real numbers never go into this public repository. A click rate outside 0 to 1 is refused, because it would mean another unit.
