// The options follow Ghostty's src/renderer/shadertoy.zig, so that both accept the same shaders.
#include "YenShader/YenShader.h"
#include "glslang/Include/glslang_c_interface.h"
#include "glslang/Public/resource_limits_c.h"
#include "spirv_cross_c.h"
#include <cstring>
#include <memory>
#include <string>

namespace {
template <auto Free> struct Delete {
    template <typename T> void operator()(T *value) const { Free(value); }
};
template <typename T, auto Free> using Owned = std::unique_ptr<T, Delete<Free>>;

struct Process {
    Process() { glslang_initialize_process(); }
    ~Process() { glslang_finalize_process(); }
};

bool compile(const char *glsl, std::string &text) {
    Process process;
    glslang_input_t input{};
    input.language = GLSLANG_SOURCE_GLSL;
    input.stage = GLSLANG_STAGE_FRAGMENT;
    input.client = GLSLANG_CLIENT_VULKAN;
    input.client_version = GLSLANG_TARGET_VULKAN_1_2;
    input.target_language = GLSLANG_TARGET_SPV;
    input.target_language_version = GLSLANG_TARGET_SPV_1_5;
    input.code = glsl;
    input.default_version = 100;
    input.default_profile = GLSLANG_NO_PROFILE;
    input.messages = GLSLANG_MSG_DEFAULT_BIT;
    input.resource = glslang_default_resource();

    Owned<glslang_shader_t, glslang_shader_delete> shader(glslang_shader_create(&input));
    if (!shader) return false;
    if (!glslang_shader_preprocess(shader.get(), &input) || !glslang_shader_parse(shader.get(), &input)) {
        text = glslang_shader_get_info_log(shader.get());
        text += glslang_shader_get_info_debug_log(shader.get());
        return false;
    }
    Owned<glslang_program_t, glslang_program_delete> program(glslang_program_create());
    glslang_program_add_shader(program.get(), shader.get());
    if (!glslang_program_link(program.get(), GLSLANG_MSG_SPV_RULES_BIT | GLSLANG_MSG_VULKAN_RULES_BIT)) {
        text = glslang_program_get_info_log(program.get());
        text += glslang_program_get_info_debug_log(program.get());
        return false;
    }
    glslang_program_SPIRV_generate(program.get(), GLSLANG_STAGE_FRAGMENT);

    spvc_context created = nullptr;
    if (spvc_context_create(&created) != SPVC_SUCCESS) return false;
    Owned<spvc_context_s, spvc_context_destroy> context(created);
    spvc_parsed_ir ir = nullptr;
    spvc_compiler compiler = nullptr;
    spvc_compiler_options options = nullptr;
    const char *metal = nullptr;
    bool done = spvc_context_parse_spirv(created, glslang_program_SPIRV_get_ptr(program.get()),
                                         glslang_program_SPIRV_get_size(program.get()), &ir) == SPVC_SUCCESS
        && spvc_context_create_compiler(created, SPVC_BACKEND_MSL, ir, SPVC_CAPTURE_MODE_TAKE_OWNERSHIP, &compiler)
            == SPVC_SUCCESS
        && spvc_compiler_create_compiler_options(compiler, &options) == SPVC_SUCCESS
        // Keeps the uniform block at buffer 1 and the terminal at texture 0.
        && spvc_compiler_options_set_bool(options, SPVC_COMPILER_OPTION_MSL_ENABLE_DECORATION_BINDING, SPVC_TRUE)
            == SPVC_SUCCESS
        && spvc_compiler_install_compiler_options(compiler, options) == SPVC_SUCCESS
        && spvc_compiler_compile(compiler, &metal) == SPVC_SUCCESS;
    text = done ? metal : spvc_context_get_last_error_string(created);
    return done;
}
} // namespace

char *yen_shader_translate(const char *glsl, bool *translated) {
    std::string text;
    *translated = compile(glsl, text);
    return strdup(text.c_str());
}
