--[[ Reel — open latest shortlist: run inside DaVinci Resolve (Workspace › Scripts › Edit).

Imports the newest reel shortlist the photo site wrote (Posts ▸ Instagram ▸ a reel draft ▸ "Open in Resolve",
tools/reel_resolve.py; ~/.vlog/site_reel_latest.txt names it) as a timeline on the original footage, named after
the draft. It goes into the open project when that project runs at 29.97 fps (or has no timeline yet, then it is set
to 29.97), else into a project "Reels from the site". A second run after the draft changed imports the new version
next to the old one ("<name> 1215-0130"). It prints what it did in Workspace › Console and in
~/.vlog/resolve_scripts.log.

Lua, not Python: Resolve lists .py menu scripts only with a python.org Python installed (video-editor
resolve_open.lua). Installed by tools/reel_resolve.py; edit it there, not in Resolve's Scripts folder.
]]

local HOME = os.getenv("HOME")
local POINTER = HOME .. "/.vlog/site_reel_latest.txt"
local LOGFILE = HOME .. "/.vlog/resolve_scripts.log"
local PROJECT = "Reels from the site"
local FPS = "29.97"

local function log(line)
  print(line)
  local f = io.open(LOGFILE, "a")
  if f then f:write(os.date("%Y-%m-%d %H:%M:%S "), "reel: ", line, "\n"); f:close() end
end

local function notify(body)
  body = body:gsub("\\", ""):gsub('"', "'")
  os.execute('osascript -e "display notification \\"' .. body .. '\\" with title \\"Reel — open latest shortlist\\"" ' ..
             '>/dev/null 2>&1 &')
end

local function fits(proj, w, h)
  if tonumber(proj:GetSetting("timelineFrameRate")) == tonumber(FPS) then return true end
  if proj:GetTimelineCount() > 0 then return false end
  proj:SetSetting("timelineResolutionWidth", w)
  proj:SetSetting("timelineResolutionHeight", h)
  proj:SetSetting("timelineFrameRate", FPS)
  return tonumber(proj:GetSetting("timelineFrameRate")) == tonumber(FPS)
end

local function has_timeline(proj, name)
  for i = 1, proj:GetTimelineCount() do
    local tl = proj:GetTimelineByIndex(i)
    if tl and tl:GetName() == name then return true end
  end
  return false
end

local function main()
  local f = io.open(POINTER, "r")
  if not f then
    log("no shortlist yet: press 'Open in Resolve' on a reel draft (Posts ▸ Instagram) first")
    return "no shortlist yet"
  end
  local fcpxml, name, w, h = f:read("*l"), f:read("*l"), f:read("*l"), f:read("*l")
  f:close()
  if not fcpxml or not io.open(fcpxml, "r") then
    log("can't read the shortlist file: " .. tostring(fcpxml))
    return "the shortlist file is missing"
  end
  local pm = resolve:GetProjectManager()
  local proj = pm:GetCurrentProject()
  if not proj or not fits(proj, w, h) then
    log("current project " .. (proj and ("'" .. proj:GetName() .. "' runs at " ..
        tostring(proj:GetSetting("timelineFrameRate")) .. " fps") or "none") .. " → project '" .. PROJECT .. "'")
    proj = pm:LoadProject(PROJECT) or pm:CreateProject(PROJECT)
    if not proj or not fits(proj, w, h) then
      log("FAILED: no project at " .. FPS .. " fps. Import it by hand: File › Import › Timeline… → " .. fcpxml)
      return "failed, see the Console"
    end
  end
  local tl_name = name
  if has_timeline(proj, tl_name) then tl_name = name .. " " .. os.date("%m%d-%H%M") end
  log("importing " .. fcpxml .. " into '" .. proj:GetName() .. "' as '" .. tl_name .. "'")
  local tl = proj:GetMediaPool():ImportTimelineFromFile(fcpxml, {timelineName = tl_name, importSourceClips = true})
  if not tl then
    log("import failed (Resolve's log: ~/Library/Application Support/Blackmagic Design/DaVinci Resolve/logs/" ..
        "davinci_resolve.log). By hand: File › Import › Timeline… → " .. fcpxml)
    return "import failed, see the Console"
  end
  proj:SetCurrentTimeline(tl)
  local n = 0
  for _ in pairs(tl:GetItemListInTrack("video", 1) or {}) do n = n + 1 end
  log(string.format("imported '%s': %d clips", tl:GetName(), n))
  return string.format("'%s': %d clips", tl:GetName(), n)
end

resolve = resolve or (Resolve and Resolve()) or (bmd and bmd.scriptapp and bmd.scriptapp("Resolve"))
if not resolve then
  log("no connection to Resolve: run it from Workspace › Scripts")
else
  local ok, res = xpcall(main, debug.traceback)
  if not ok then log("FAILED: " .. tostring(res)) end
  notify(ok and tostring(res) or "failed, see the Console")
end
