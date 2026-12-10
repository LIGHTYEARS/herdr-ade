-- Loaded into this embedded Neovim only. Buffer text travels on revision changes;
-- cursor, window layout and picker selection have independent lifetimes.
local api, fn = vim.api, vim.fn
local channel = ...
local picker_rows, finder_rows = 25, 12
local query_acks = setmetatable({}, {__mode="k"})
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

local function cursor_diagnostic(buf, row)
  local best
  for _, d in ipairs(vim.diagnostic.get(buf, {lnum=row-1})) do
    if not best or d.severity < best.severity then best = d end
  end
  if best then return {message=best.message, source=best.source, severity=best.severity} end
end

local composition_acks = {}
local function commit_composition(a)
  composition_acks[a.win] = a.seq
  if api.nvim_get_current_win() ~= a.win or api.nvim_get_current_buf() ~= a.buf
      or not api.nvim_get_mode().mode:match("^[iR]") then return end
  -- Normal commits go through the live insert engine. Successive commits
  -- can arrive before an SSH round trip has acknowledged the prior cursor.
  if a.atCursor then
    if a.text ~= "" then api.nvim_paste(a.text, true, -1) end
    return
  end
  -- A text service may reconvert an existing word. Apply only to the
  -- exact revision and original text selected by the native text service.
  if api.nvim_buf_get_changedtick(a.buf) ~= a.tick then
    vim.rpcnotify(channel, "ade.notice", "文本已更新，请重新确认输入")
    previous, revisions = nil, {}
    return
  end
  local function bytepos(pos)
    local row = pos[1]-1
    local line = api.nvim_buf_get_lines(a.buf,row,row+1,true)[1]
    return row, vim.str_byteindex(line, "utf-16", pos[2], false)
  end
  local sr, sc = bytepos(a.from)
  local er, ec = bytepos(a.to)
  if table.concat(api.nvim_buf_get_text(a.buf, sr, sc, er, ec, {}), "\n") ~= a.old then
    previous, revisions = nil, {}
    return
  end
  local lines = vim.split(a.text, "\n", {plain=true})
  api.nvim_buf_set_text(a.buf, sr, sc, er, ec, lines)
  api.nvim_win_set_cursor(a.win, {sr+#lines, (#lines == 1 and sc or 0) + #lines[#lines]})
end

-- Snacks leaves insert mode asynchronously when cancelling a search. Save the
-- editor viewport before opening the picker, including its exact byte column.
local departed = {}
api.nvim_create_autocmd("WinLeave", {callback=function()
  local win = api.nvim_get_current_win()
  departed[win] = {buf=api.nvim_win_get_buf(win), view=fn.winsaveview()}
end})
api.nvim_create_autocmd("WinClosed", {callback=function(e)
  local win = tonumber(e.match)
  departed[win], composition_acks[win] = nil, nil
end})

local origins = setmetatable({}, {__mode="k"})
local function remember_origin(p)
  if origins[p] or not api.nvim_win_is_valid(p.main) then return end
  local win, buf = p.main, api.nvim_win_get_buf(p.main)
  local saved = departed[win]
  local view = saved and saved.buf == buf and saved.view or api.nvim_win_call(win, fn.winsaveview)
  origins[p] = {win=win, buf=buf, view=view}
end

local function dismiss(p)
  remember_origin(p)
  local origin = origins[p]
  local function restore()
    if origin and api.nvim_get_current_win() == origin.win and api.nvim_win_get_buf(origin.win) == origin.buf then
      fn.winrestview(origin.view)
    end
  end
  if api.nvim_get_mode().mode:match("^[iR]") then
    -- Neovim moves the cursor left when stopinsert completes, which happens
    -- after Snacks has already restored the previous window.
    local hook = api.nvim_create_autocmd("ModeChanged", {pattern="[iR]*:n*", once=true, callback=restore})
    vim.defer_fn(function() pcall(api.nvim_del_autocmd, hook) end, 500)
  end
  p:close()
  vim.schedule(restore)
end

-- Neovim selects screen columns but GPUI selects buffer text. Project only
-- the current document page, including any glyph touched by the rectangle.
local function block_selection(win, anchor, cursor, first, lines)
  local top, bottom = math.min(anchor[2],cursor[2]), math.max(anchor[2],cursor[2])
  local a, b = fn.virtcol("v", true), fn.virtcol(".", true)
  if anchor[2] > cursor[2] or (anchor[2] == cursor[2] and a[1] > b[1]) then a, b = b, a end
  local left, right = math.min(a[1], b[1]), math.max(a[2], b[2])
  if cursor[5] == vim.v.maxcol then right = vim.v.maxcol
  elseif vim.o.selection == "exclusive" and a[2] < b[1] then right = b[1]-1 end
  local ranges = {}
  for row = math.max(first, top), math.min(first+#lines-1, bottom) do
    local text = lines[row-first+1]
    local last = fn.virtcol({row, "$"})-1
    local from, to = #text, #text
    if left <= last then
      from = fn.virtcol2col(win,row,left)-1
      if right < last then
        local final_byte = fn.virtcol2col(win,row,right)-1
        to = fn.byteidx(text, fn.charidx(text,final_byte)+1)
      end
    end
    table.insert(ranges, {row, vim.str_utfindex(text,"utf-16",from,false), vim.str_utfindex(text,"utf-16",to,false)})
  end
  return ranges
end

local function publish()
  local active = api.nvim_get_current_win()
  local mode = api.nvim_get_mode().mode
  local docs, used = {}, {}
  local function document(win, name, match_pos)
    local buf = api.nvim_win_get_buf(win)
    local cursor = api.nvim_win_get_cursor(win)
    local count = api.nvim_buf_line_count(buf)
    -- Large sources are paged around the cursor, including very long single lines
    -- as whole lines so a byte offset always names the actual buffer text.
    local page = 500
    local first, last = 1, count
    if match_pos then
      -- Keep the hit on screen while the native query field owns focus.
      first = math.max(1, math.min(count, match_pos[1]) - 3)
      last = math.min(count, first + finder_rows + 4)
    elseif count > 4000 or api.nvim_buf_get_offset(buf, count) > 1024 * 1024 then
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
    local anchor, block
    if win == active and (mode == "v" or mode == "V" or mode == "\22") then
      local v = fn.getpos("v")
      anchor = position(buf, {v[2], math.max(0, v[3] - 1)})
      if mode == "\22" then block = block_selection(win,v,fn.getcurpos(),first,used[id].lines) end
    end
    return {win=win, buf=buf, name=name or api.nvim_buf_get_name(buf), ft=ft,
      first=first, last=last, count=count, matchRow=match_pos and match_pos[1], tick=api.nvim_buf_get_changedtick(buf),
      cursor=position(buf, cursor), compositionAck=composition_acks[win], anchor=anchor, block=block, tabsize=vim.bo[buf].tabstop,
      diagnostic=win == active and cursor_diagnostic(buf,cursor[1]) or nil, modified=vim.bo[buf].modified}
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
  local function describe_picker(picker)
    local list, items = picker.list, {}
    local cwd = picker:cwd()
    local count = list:count()
    local limit = picker.opts.source == "explorer" and picker_rows or finder_rows
    local top = math.max(1, math.min(list.top, list.cursor, count - limit + 1))
    top = math.max(top, list.cursor - limit + 1)
    for index = top, math.min(count, top + limit - 1) do
      local item = list:get(index)
      if item then
        local file = item.file
        local relative = file and (vim.fs.relpath(cwd, file) or file)
        local pos = item.pos
        local hit = type(item.line) == "string" and pos and type(pos[1]) == "number"
        table.insert(items, {index=index, path=file or item.text or "", file=relative,
          name=file and vim.fs.basename(file) or item.text or "", parent=relative and vim.fs.dirname(relative),
          depth=relative and file ~= cwd and select(2, relative:gsub("/", "")) + 1 or 0,
          line=hit and item.line or nil, row=pos and pos[1], col=pos and pos[2],
          dir=item.dir or false, open=item.open or false, status=item.status, selected=list:is_selected(item)})
      end
    end
    remember_origin(picker)
    local result = {id=picker.id, main=picker.main, cwd=cwd, title=picker.title, source=picker.opts.source, query=picker.input:get(),
      count=count, index=list.cursor, items=items, focus=picker:current_win()}
    local input = picker.input.win
    result.editing = input.win == active and mode:sub(1,1) == "i"
    result.queryAck = query_acks[picker] or 0
    if input:win_valid() then
      result.queryCursor = position(input.buf, api.nvim_win_get_cursor(input.win))[2]
    end
    local preview = picker.preview.win
    local current = picker:current()
    if preview:win_valid() and current then
      result.preview = document(preview.win, current.file, type(current.line) == "string" and current.pos or nil)
    end
    return result
  end
  local all = pickers()
  local focused_picker = false
  for _, picker in ipairs(all) do
    if picker.list and picker.input.win:buf_valid() then
      local key = picker.opts.source == "explorer" and "explorer" or "picker"
      model[key] = describe_picker(picker)
      focused_picker = focused_picker or picker:is_focused()
    end
  end
  local active_config = api.nvim_win_get_config(active)
  if active_config.relative ~= "" and not focused_picker then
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
  return #all > 0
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
  "DiagnosticChanged","CompleteChanged","CompleteDone","WinScrolled","FileType"}, {callback=function() refresh() end})
vim.on_key(function() refresh() end, api.nvim_create_namespace("ade.input"))

_G.ade_view_action = function(a)
  if a.type == "size" then
    vim.o.columns, vim.o.lines = a.cols, a.rows
    picker_rows = math.max(1, a.pickerRows or a.rows - 5)
    finder_rows = math.max(1, a.finderRows or 12)
  elseif a.type == "files" or a.type == "explorer" then
    if not _G.Snacks then error("此会话未加载 Snacks") end
    if a.type == "explorer" then
      local current = Snacks.picker.get({source="explorer"})[1]
      if current then current:close() else Snacks.explorer() end
    else
      Snacks.picker.files()
    end
  elseif a.type == "pick" or a.type == "search" or a.type == "move" or a.type == "dismiss" or a.type == "query_edit" then
    for _, p in ipairs(pickers()) do
      if p.id == a.id then
        if a.type == "dismiss" then dismiss(p)
        elseif a.type == "query_edit" then
          local input = p.input.win
          if input:win_valid() and a.seq > (query_acks[p] or 0) then
            query_acks[p] = a.seq
            local text = a.text:gsub("[\r\n]+", " ")
            if p.input:get() ~= text then
              -- The same TextChanged hook as keyboard input drives the matcher.
              api.nvim_buf_set_lines(input.buf, 0, -1, false, {text})
            end
            local byte = a.cursor and vim.str_byteindex(text, "utf-16", a.cursor, false) or #text
            api.nvim_win_set_cursor(input.win, {1, byte})
          end
        elseif a.type == "search" then p.input.win:focus(); vim.cmd.startinsert()
        elseif a.type == "move" then p.list:move(a.steps)
        else
          local item = p.list:get(a.index)
          if item and (item.file or item.text or "") == a.path
            and (not a.row or (item.pos and item.pos[1] == a.row and item.pos[2] == a.col)) then
            p.list:view(a.index, nil, true)
            if a.confirm then p:action("confirm") end
          end
        end
      end
    end
  elseif a.type == "composition" then
    commit_composition(a)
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
