-- Loaded into this embedded Neovim only. Buffer text travels on revision changes;
-- cursor, window layout and picker selection have independent lifetimes.
local api, fn = vim.api, vim.fn
local channel = ...
local picker_rows = 25
local previous, revisions, scheduled = nil, {}, false
vim.ui_attach(api.nvim_create_namespace("ade.messages"), {ext_messages=true}, function(event, kind, chunks)
  if event == "msg_show" and (kind == "emsg" or kind == "wmsg" or kind == "echoerr") then
    local parts = {}
    for _, chunk in ipairs(chunks) do table.insert(parts, chunk[2]) end
    vim.schedule(function() vim.rpcnotify(channel, "ade.notice", table.concat(parts)) end)
  end
end)

local function changed_lines(old, lines)
  if not old then return {lines=lines} end
  local left, right = 0, 0
  local limit = math.min(#old, #lines)
  while left < limit and old[left+1] == lines[left+1] do left = left + 1 end
  while right < limit-left and old[#old-right] == lines[#lines-right] do right = right + 1 end
  return {from=left, remove=#old-left-right, lines=vim.list_slice(lines, left+1, #lines-right)}
end

local function pickers()
  local core = package.loaded["snacks.picker.core.picker"]
  return core and core.get() or {}
end

local function position(buf, pos)
  local text = api.nvim_buf_get_lines(buf, pos[1] - 1, pos[1], false)[1] or ""
  return {pos[1], vim.str_utfindex(text, "utf-16", math.min(#text, pos[2]), false)}
end

local function publish()
  local active = api.nvim_get_current_win()
  local mode = api.nvim_get_mode().mode
  local docs, used = {}, {}
  local function document(win, name)
    local buf = api.nvim_win_get_buf(win)
    local cursor = api.nvim_win_get_cursor(win)
    local count = api.nvim_buf_line_count(buf)
    -- Large sources are paged around the cursor, including very long single lines
    -- as whole lines so a byte offset always names the actual buffer text.
    local page = 500
    local first, last = 1, count
    if count > 4000 or api.nvim_buf_get_offset(buf, count) > 1024 * 1024 then
      first = math.max(1, math.floor((cursor[1] - 1) / page) * page - page + 1)
      last = math.min(count, first + 3 * page - 1)
    end
    local ft = vim.bo[buf].filetype:gsub("%.snacks_picker_preview$", "")
    local rev = table.concat({buf, api.nvim_buf_get_changedtick(buf), first, last, ft}, "/")
    local id = tostring(win)
    local old = revisions[id]
    if old and old.rev == rev then
      used[id] = old
    else
      local lines = api.nvim_buf_get_lines(buf, first - 1, last, false)
      local same = old and old.buf == buf and old.first == first and old.ft == ft
      docs[id] = changed_lines(same and old.lines or nil, lines)
      used[id] = {rev=rev, buf=buf, first=first, ft=ft, lines=lines}
    end
    local anchor
    if win == active and (mode == "v" or mode == "V" or mode == "\22") then
      local v = fn.getpos("v")
      anchor = position(buf, {v[2], math.max(0, v[3] - 1)})
    end
    return {win=win, buf=buf, name=name or api.nvim_buf_get_name(buf), ft=ft,
      first=first, last=last, count=count, tick=api.nvim_buf_get_changedtick(buf),
      cursor=position(buf, cursor), anchor=anchor, tabsize=vim.bo[buf].tabstop,
      modified=vim.bo[buf].modified}
  end

  local function layout(node)
    if node[1] ~= "leaf" then
      local children = {}
      for _, child in ipairs(node[2]) do
        local pane = layout(child)
        if pane then table.insert(children, pane) end
      end
      if #children == 1 then return children[1] end
      if #children > 1 then
        local width, height = 0, 0
        for _, c in ipairs(children) do
          local w, h = c.width or 1, c.height or 1
          width = node[1] == "row" and width + w or math.max(width, w)
          height = node[1] == "col" and height + h or math.max(height, h)
        end
        return {kind=node[1], children=children, width=width, height=height}
      end
      return
    end
    local win = node[2]
    local buf = api.nvim_win_get_buf(win)
    local ft, bt = vim.bo[buf].filetype, vim.bo[buf].buftype
    if ft:match("^snacks_picker") or ft == "snacks_layout_box" then return end
    if ft == "snacks_dashboard" then return {kind="home"} end
    if bt ~= "" and bt ~= "help" and bt ~= "acwrite" and bt ~= "nowrite" then
      return {kind="unsupported", name=ft ~= "" and ft or bt}
    end
    return {kind="document", doc=document(win), width=api.nvim_win_get_width(win), height=api.nvim_win_get_height(win)}
  end

  local model = {mode=mode, active=active, layout=layout(fn.winlayout()), cwd=fn.getcwd()}
  local all = pickers()
  local picker = all[#all]
  if picker and picker.list and picker.input.win:buf_valid() then
    local list, items = picker.list, {}
    local cwd = picker:cwd()
    local count = list:count()
    local limit = picker_rows
    local top = math.max(1, math.min(list.top, list.cursor, count - limit + 1))
    top = math.max(top, list.cursor - limit + 1)
    for index = top, math.min(count, top + limit - 1) do
      local item = list:get(index)
      if item then
        local path = item.file or item.text or ""
        local relative = vim.fs.relpath(cwd, path) or path
        local depth = select(2, relative:gsub("/", "")) + 1
        table.insert(items, {index=index, path=path, name=vim.fs.basename(path), parent=vim.fs.dirname(relative),
          depth=path == cwd and 0 or depth, dir=item.dir or false, open=item.open or false,
          status=item.status, selected=list:is_selected(item)})
      end
    end
    model.picker = {id=picker.id, title=picker.title, source=picker.opts.source, query=picker.input:get(),
      count=count, index=list.cursor, items=items, focus=picker:current_win()}
    local preview = picker.preview.win
    if preview:win_valid() and picker:current() then
      model.picker.preview = document(preview.win, picker:current().file)
    end
  end
  local active_config = api.nvim_win_get_config(active)
  if active_config.relative ~= "" and not (picker and picker:is_focused()) then
    local buf = api.nvim_win_get_buf(active)
    model.layout = {kind="unsupported", name=vim.bo[buf].filetype ~= "" and vim.bo[buf].filetype or "floating window"}
  end
  if mode:sub(1,1) == "c" then
    model.command = {prefix=fn.getcmdtype(), text=fn.getcmdline(), pos=vim.str_utfindex(fn.getcmdline(), "utf-16", fn.getcmdpos()-1, false)}
  end
  if fn.pumvisible() == 1 then
    local info = fn.complete_info({"selected","items"})
    local entries = {}
    local start = math.max(1, info.selected - 5)
    for i=start, math.min(#info.items, start+11) do
      local item = info.items[i]
      table.insert(entries, {index=i-1, text=item.abbr ~= "" and item.abbr or item.word, kind=item.kind})
    end
    model.completion = {items=entries, selected=info.selected}
  end
  if not vim.deep_equal(model, previous) or next(docs) then
    vim.rpcnotify(channel, "ade.presentation", {model=model, docs=docs})
    previous, revisions = model, used
  end
  return picker ~= nil
end

local function refresh(delay)
  if scheduled then return end
  scheduled = true
  vim.defer_fn(function()
    scheduled = false
    local ok, observing = pcall(publish)
    if not ok then
      vim.rpcnotify(channel, "ade.notice", tostring(observing))
    elseif observing then
      -- The Snacks finder and preview can finish after the input event.
      refresh(45)
    end
  end, delay or 0)
end
api.nvim_create_autocmd({"VimEnter","BufEnter","BufFilePost","BufWritePost","BufModifiedSet",
  "WinEnter","WinClosed","WinResized","TabEnter","CursorMoved","CursorMovedI","TextChanged",
  "TextChangedI","TextChangedP","ModeChanged","CmdlineChanged","CmdlineEnter","CmdlineLeave",
  "CompleteChanged","CompleteDone","WinScrolled","FileType"}, {callback=function() refresh() end})
vim.on_key(function() refresh() end, api.nvim_create_namespace("ade.input"))

_G.ade_view_action = function(a)
  if a.type == "size" then
    vim.o.columns, vim.o.lines = a.cols, a.rows
    picker_rows = math.max(1, a.pickerRows or a.rows - 5)
  elseif a.type == "files" or a.type == "explorer" then
    if not _G.Snacks then error("此会话未加载 Snacks") end
    Snacks.picker[a.type]()
  elseif a.type == "pick" or a.type == "search" or a.type == "move" then
    for _, p in ipairs(pickers()) do
      if p.id == a.id then
        if a.type == "search" then p.input.win:focus(); vim.cmd.startinsert()
        elseif a.type == "move" then p.list:move(a.steps)
        else
          local item = p.list:get(a.index)
          if item and (item.file or item.text) == a.path then
            p.list:view(a.index, nil, true)
            if a.confirm then p:action("confirm") end
          end
        end
      end
    end
  elseif a.type == "cursor" and api.nvim_win_is_valid(a.win) and api.nvim_win_get_buf(a.win) == a.buf then
    local buf = a.buf
    if api.nvim_buf_get_changedtick(buf) ~= a.tick then return end
    local line = api.nvim_buf_get_lines(buf, a.row-1, a.row, true)[1]
    if line then
      api.nvim_set_current_win(a.win)
      api.nvim_win_set_cursor(a.win, {a.row, vim.str_byteindex(line, "utf-16", a.col, false)})
    end
  elseif a.type == "complete" then
    api.nvim_select_popupmenu_item(a.index, true, true, {})
  end
  refresh()
end
refresh()
