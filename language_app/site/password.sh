#!/bin/zsh
# Sets or changes the password of https://learn.ryanmcl.com. Changing it signs every device out.
setopt pipefail; export WRANGLER_SEND_METRICS=false
export CURL_HOME=$(mktemp -d); trap 'rm -rf "$CURL_HOME"' EXIT; print 'doh-url = "https://1.1.1.1/dns-query"' > "$CURL_HOME/.curlrc"   # a home router can lag behind on new addresses
read -rs "a?New password (at least 10 characters, nothing shows while you type): "; print
if (( ${#a} < 10 )); then print "That's shorter than 10 characters. Nothing was changed."; exit 1; fi
read -rs "b?Type it once more: "; print
if [[ $a != $b ]]; then print "Those two weren't the same. Nothing was changed."; exit 1; fi
print -rn -- "$a" | wrangler secret put SITE_PASSWORD --name road-languages >/dev/null 2>&1 || { print "Cloudflare didn't accept it. Nothing was changed. Run 'wrangler login' and try again."; exit 1; }
print "Saved. Checking that it opens the app..."
for i in {1..10}; do sleep 3
  c=$(print -rn -- "$a" | curl -s -m 15 -o /dev/null -w '%{http_code}' --data-urlencode password@- https://learn.ryanmcl.com/login)
  if [[ $c == 303 ]]; then
    print "It works. Now trying to get in without it..."; r=$(SITE_PASSWORD=$a zsh "${0:A:h}/gate.sh" https://learn.ryanmcl.com)
    if [[ $? == 0 ]]; then print "All $(print -r -- $r | grep -c '^ok') checks passed. Open learn.ryanmcl.com in Safari on your iPhone."; exit 0; fi
    print -r -- "$r" | grep FAIL; print "Your password works, but these checks failed. Tell Claude."; exit 1
  fi
  [[ $c == 429 ]] && sleep 30
done
print "It's saved, but the app didn't open with it yet (answer $c). Wait a minute and try it on your phone."; exit 1
