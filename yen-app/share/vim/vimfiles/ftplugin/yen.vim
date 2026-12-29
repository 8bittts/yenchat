" Vim filetype plugin file
" Language: YEN config file
" Maintainer: YEN <https://github.com/8bittts/yenchat>
"
" THIS FILE IS AUTO-GENERATED

if exists('b:did_ftplugin')
  finish
endif
let b:did_ftplugin = 1

setlocal commentstring=#\ %s
setlocal iskeyword+=-

" Use syntax keywords for completion
setlocal omnifunc=syntaxcomplete#Complete

" Ask yen to explain config keywords
setlocal keywordprg=yen\ +explain-config

let b:undo_ftplugin = 'setl cms< isk< ofu< kp<'

if !exists('current_compiler')
  compiler yen
  let b:undo_ftplugin .= " makeprg< errorformat<"
endif
