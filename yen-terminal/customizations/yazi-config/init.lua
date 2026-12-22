-- YEN in the window title, where Yazi writes "Yazi: {cwd}".
ps.sub("ind-app-title", function(args)
  args.value = "YEN: " .. tostring(cx.active.current.cwd)
  return args
end)
