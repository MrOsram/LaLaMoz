# Third-party notices

## tiny-ava v2 — Persian/English local text-to-speech

- Upstream project: [mallahyari/tiny-ava](https://github.com/mallahyari/tiny-ava)
- Pinned source revision: `cfc21c2fda8c5808096db5e5fbb6d10ff36adbbf`
- The browser worker is adapted from the upstream `demo/worker.js` and is licensed under Apache License 2.0. A copy is included at `licenses/APACHE-2.0-tiny-ava.txt`.
- Model weights are loaded directly from the pinned upstream revision and are licensed under [Creative Commons Attribution 4.0 International (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/).
- Required attribution: **Powered by tiny-ava (Mehdi Allahyari / OncillaAI)** — [model card](https://huggingface.co/mehdi-hf/tiny-ava).
- Persian G2P assets: [mehdi-hf/persian-g2p-tiny](https://huggingface.co/mehdi-hf/persian-g2p-tiny), MIT.
- ONNX Runtime Web is loaded as a pinned browser runtime from jsDelivr; it is not vendored into this repository.

The tiny-ava weights are not copied into this repository. The browser downloads them from the immutable upstream commit and stores them in the user's CacheStorage after first use.
