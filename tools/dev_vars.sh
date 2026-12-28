# Sourced by serve.sh (bash) and tests/security_local.sh (zsh).
#
# Passwords and keys never go on a command line: every program that lists the
# running processes sees it there, and it ends up in that program's logs. So the
# dev server gets them the way wrangler documents, from a .dev.vars file beside
# wrangler.toml, readable by this user only and never in git.

# write_dev_vars <file> NAME...   writes the shell variables of these names, an
# unset one as empty. A file that is already right is left alone: wrangler
# reloads when it changes.
write_dev_vars() {
    local file=$1 name value quote; shift
    (
        umask 077
        for name in "$@"; do
            eval "value=\${$name-}"
            # wrangler takes the text between single quotes or backticks as it stands.
            quote="'"
            case $value in *"'"*) quote='`' ;; esac
            case $value in
                *'
'*|*"'"*'`'*|*'`'*"'"*) echo "dev_vars: $name has characters .dev.vars can't hold" >&2; exit 1 ;;
            esac
            printf '%s=%s%s%s\n' "$name" "$quote" "$value" "$quote"
        done > "$file.new"
    ) || { rm -f "$file.new"; return 1; }
    if cmp -s "$file.new" "$file"; then rm -f "$file.new"; chmod 600 "$file"
    else mv -f "$file.new" "$file"; fi
}
