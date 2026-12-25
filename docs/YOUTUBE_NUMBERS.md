# YouTube numbers

AIDeos can keep the views, retention and click rate of each published film next to the film.
Reading, storing and showing are built. **The sign-in is not built**, so no numbers can be fetched yet.

## Use

```bash
aideos youtube link my-film https://youtu.be/VIDEO_ID --published 2026-12-01
aideos youtube numbers            # every linked film
aideos youtube numbers my-film --json
aideos youtube refresh            # refused until the sign-in exists
```

In the Studio, the Check lens has a YouTube panel with the same numbers and the retention curve over the length of the film.

The numbers live in `videos/<film>/youtube.json`, which is never in git. A number that YouTube did not give stays empty. It is never shown as zero.

## Where each number comes from

| Number | Official source |
| --- | --- |
| Views, average time watched, average share watched | YouTube Analytics API: `views`, `averageViewDuration`, `averageViewPercentage` |
| Retention curve (100 points) | YouTube Analytics API: `audienceWatchRatio` by `elapsedVideoTimeRatio` |
| Thumbnail showings and click rate | YouTube Reporting API: the daily `channel_reach_basic_a1` file |

Click rate over several days is weighted by how often the thumbnail was shown each day.

## What the sign-in has to provide

`youtubeConnection()` in `backend/youtube/reader.ts` is the one place to connect it. It must return:

- an access token for the read-only permission `yt-analytics.readonly` of the account that owns the channel
- the `fetch` to use

Things to know on the day it is connected:

1. The first refresh asks YouTube to start the daily click-rate file. It is a setting of the reporting service and changes nothing viewers can see.
2. YouTube then needs up to 48 hours for the first file. It deletes each file after 60 days, so refresh at least that often. Days already read are kept here.
3. The samples in `test_fixtures/youtube/` were written from Google's documentation. They were not recorded from a real account. Compare the first real answers with them. A click rate outside 0 to 1 is refused, because it would mean another unit.
