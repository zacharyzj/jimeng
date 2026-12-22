// Each entry pins a Hugging Face revision and its LFS byte count and SHA-256.
// Both models use the same Qwen 3 4B weights with different CLIPLoader types.
const qwen = [
  'text_encoders/qwen_3_4b_fp8_mixed.safetensors',
  5631994051,
  '72450b19758172c5a7273cf7de729d1c17e7f434a104a00167624cba94f68f15',
  'https://huggingface.co/Comfy-Org/z_image_turbo/resolve/6fc90a3b1b653e935a0d175e260736de25b84df5/split_files/text_encoders/qwen_3_4b_fp8_mixed.safetensors',
]

export const imageFiles = {
  'z-image-turbo': [
    [
      'diffusion_models/z_image_turbo_int8_convrot.safetensors',
      6201001296,
      'be517ebd47c912a5626a588e1aeea43e6be4a43c0cdcd2b48a2a780d9f358635',
      'https://huggingface.co/Comfy-Org/z_image_turbo/resolve/6fc90a3b1b653e935a0d175e260736de25b84df5/split_files/diffusion_models/z_image_turbo_int8_convrot.safetensors',
    ],
    qwen,
    [
      'vae/ae.safetensors',
      335304388,
      'afc8e28272cd15db3919bacdb6918ce9c1ed22e96cb12c4d5ed0fba823529e38',
      'https://huggingface.co/Comfy-Org/z_image_turbo/resolve/6fc90a3b1b653e935a0d175e260736de25b84df5/split_files/vae/ae.safetensors',
    ],
  ],
  'flux-2-klein-4b': [
    [
      'diffusion_models/flux-2-klein-4b-fp8.safetensors',
      4070624520,
      '97ed34fe0567e436200f2faee3939b88f2b5d99f8af2a4dc16532c4245c0ccb6',
      'https://huggingface.co/black-forest-labs/FLUX.2-klein-4b-fp8/resolve/5b4408e59397a4a37ccb46afe426d8ed86379441/flux-2-klein-4b-fp8.safetensors',
    ],
    qwen,
    [
      'vae/flux2-vae.safetensors',
      336211292,
      '868fe7b343cc8f3a19dbcfcafbc3d5f888802be3f89bd81b65b3621a066ce8f3',
      'https://huggingface.co/Comfy-Org/Flux-2-Klein-4B/resolve/5b3abca5c0dc1ecd4eaf3340868d09063fc1c965/split_files/vae/flux2-vae.safetensors',
    ],
  ],
}
