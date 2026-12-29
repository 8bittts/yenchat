" Vim compiler file
" Language: YEN config file
" Maintainer: YEN <https://github.com/8bittts/yenchat>
"
" THIS FILE IS AUTO-GENERATED

if exists("current_compiler")
  finish
endif
let current_compiler = "yen"

CompilerSet makeprg=yen\ +validate-config\ --config-file=%:S
CompilerSet errorformat=%f:%l:%m,%m
