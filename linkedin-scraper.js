// linkedin-scraper.js

const express = require("express");
const bodyParser = require("body-parser");
const puppeteer = require("puppeteer");

const app = express();
app.use(bodyParser.json());

let browser = null;
let browserLaunching = false;

// Health / ping endpoint
app.get("/healthz", (req, res) => {
  res.json({ status: "ok" });
});

// Utility: sleep
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Main scrape endpoint
app.post("/scrape", async (req, res) => {
  const { postId, sortOrder = "most_relevant", limit = 50 } = req.body;
  if (!postId) {
    return res.status(400).json({ error: "Missing postId" });
  }

  // Launch browser if needed
  if (!browser && !browserLaunching) {
    browserLaunching = true;
    try {
      browser = await puppeteer.launch({
        headless: true,
        args: [
          "--no-sandbox",
          "--disable-setuid-sandbox",
          "--disable-dev-shm-usage",
          "--disable-gpu",
          "--disable-accelerated-2d-canvas"
        ]
      });
    } catch (err) {
      browserLaunching = false;
      console.error("Failed to launch browser:", err);
      return res.status(500).json({ error: "Browser launch failed" });
    }
    browserLaunching = false;
  }

  if (!browser) {
    return res.status(503).json({ error: "Browser not ready" });
  }

  let page = null;
  try {
    page = await browser.newPage();

    // Set UA & viewport
    await page.setUserAgent(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
    );
    await page.setViewport({ width: 1280, height: 800 });

    // Optional: intercept JSON responses for debugging
    page.on("response", async (response) => {
      try {
        const url = response.url();
        if (url.includes("/comments") || url.includes("/reactions")) {
          const ct = response.headers()["content-type"] || "";
          if (ct.includes("application/json")) {
            const j = await response.json();
            // you can log it if needed
            // console.log("Intercepted JSON:", url, j);
          }
        }
      } catch (e) {
        // ignore
      }
    });

    // Build the URL for the post
    const postUrl = `https://www.linkedin.com/feed/update/urn:li:activity:${postId}`;
    await page.goto(postUrl, { waitUntil: "networkidle2", timeout: 60000 });

    // Wait for post content
    await page.waitForSelector("div.feed-shared-update-v2__content", { timeout: 15000 });

    // Optionally expand truncated text
    try {
      const seeMore = await page.$("button[aria-label='See more']");
      if (seeMore) {
        await seeMore.click();
        await sleep(500);
      }
    } catch (e) {
      // ignore
    }

    // Scroll to load comment section
    await page.evaluate(() => {
      window.scrollBy(0, window.innerHeight);
    });
    await sleep(1000);

    // Click "load more comments" a few times heuristically
    for (let i = 0; i < 3; i++) {
      const more = await page.$("button.comments-comments-list__load-more-button");
      if (more) {
        await more.click();
        await sleep(1000);
      } else {
        break;
      }
    }

    // Extract post + comments data
    const result = await page.evaluate((limitParam, sortParam) => {
      function extractAuthor(el) {
        try {
          const nameEl = el.querySelector("span.feed-shared-actor__name");
          const profileEl = el.querySelector("a.feed-shared-actor__container-link");
          const picEl = el.querySelector("img.feed-shared-actor__avatar-image");
          const headlineEl = el.querySelector("span.feed-shared-actor__description");
          return {
            name: nameEl ? nameEl.innerText.trim() : null,
            profileUrl: profileEl ? profileEl.href : null,
            profilePic: picEl ? picEl.src : null,
            headline: headlineEl ? headlineEl.innerText.trim() : null
          };
        } catch {
          return {};
        }
      }

      const postContainer = document.querySelector("div.feed-shared-update-v2__content");
      const postTextEl = postContainer ? postContainer.querySelector("span.break-words") : null;
      const postText = postTextEl ? postTextEl.innerText.trim() : null;

      const authorMeta = extractAuthor(document.querySelector("div.feed-shared-actor"));
      const postTimestampEl = document.querySelector("span.feed-shared-actor__sub-description > span");
      const postTimestamp = postTimestampEl ? postTimestampEl.innerText.trim() : null;

      const commentNodes = Array.from(document.querySelectorAll("div.comments-comment-item")).slice(0, limitParam);

      const comments = commentNodes.map((cnode) => {
        const cid = cnode.getAttribute("data-comment-id") || null;
        const author = extractAuthor(cnode);
        const textEl = cnode.querySelector("span.comments-comment-text > span");
        const commentText = textEl ? textEl.innerText.trim() : null;
        const reactionEl = cnode.querySelector("span.comments-comment-social-bar__reactions-count");
        const reactionCount = reactionEl ? parseInt(reactionEl.innerText.trim()) || 0 : 0;

        const replyNodes = Array.from(cnode.querySelectorAll("div.comments-comment-item__reply")).map((rnode) => {
          const rauthor = extractAuthor(rnode);
          const rtextEl = rnode.querySelector("span.comments-comment-text > span");
          const rtext = rtextEl ? rtextEl.innerText.trim() : null;
          const rreactEl = rnode.querySelector("span.comments-comment-social-bar__reactions-count");
          const rreact = rreactEl ? parseInt(rreactEl.innerText.trim()) || 0 : 0;
          return {
            author: rauthor,
            text: rtext,
            reactions: rreact
          };
        });

        return {
          commentId: cid,
          author,
          text: commentText,
          reactions: reactionCount,
          replies: replyNodes
        };
      });

      return {
        post: {
          postId: null,
          text: postText,
          author: authorMeta,
          timestamp: postTimestamp
        },
        comments
      };
    }, limit, sortOrder);

    await page.close();
    return res.json({ success: true, result });
  } catch (err) {
    console.error("Error in /scrape:", err);
    if (page) {
      try {
        await page.close();
      } catch {}
    }
    return res.status(500).json({ error: err.message });
  }
});

// Graceful shutdown
process.on("SIGINT", async () => {
  if (browser) await browser.close();
  process.exit(0);
});
process.on("SIGTERM", async () => {
  if (browser) await browser.close();
  process.exit(0);
});

// Start server
const port = process.env.PORT || 3000;
app.listen(port, () => {
  console.log(`LinkedIn scraper listening on port ${port}`);
});
