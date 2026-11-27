#!/bin/bash
# Double-click to publish the committed CashCall fixes. Pushing to master triggers the Vercel deploy.
cd "$(dirname "$0")" || exit 1
rm -f .git/index.lock .git/HEAD.lock
echo "Commits about to be published:"; git log --oneline origin/master..HEAD; echo
if git push origin clean-master:master; then
  echo; echo "DONE. Vercel is deploying. You can close this window."
else
  echo; echo "PUSH FAILED. Copy the message above and send it to Claude."
fi
read -n 1 -s -r -p "Press any key to close."
