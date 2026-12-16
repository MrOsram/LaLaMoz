# Onboarding assessment games

The assessment sequence is a required part of onboarding, immediately after the core profile questions. It contains a timed arithmetic question, a three-round Simon-style color-sequence test, a three-attempt fruit reaction test, and a focus-area selection. There is no skip action; users can proceed only after recording each assessment. Results are saved with the onboarding state, and the focus areas are transferred into the profile. Once the assessments are complete, users may skip the separate, additional personalization questions or go straight to account creation.

## Reference projects

These user-provided repositories informed the mechanics and interaction patterns only; no third-party source code, sounds, or artwork are bundled in the onboarding flow. The screens are implemented with the existing HTML/CSS/JavaScript entry page so they do not add React, Unity, or other runtime dependencies.

- [Brackeys/Fruit-Ninja-Replica](https://github.com/Brackeys/Fruit-Ninja-Replica) — reference for the fruit-reaction interaction. Its README says the project is free to use commercially, but the checked-out repository has no LICENSE file; no code or Unity assets were copied.
- [JesseRWeigel/battlemath](https://github.com/JesseRWeigel/battlemath) — MIT-licensed reference for short arithmetic challenges and scoring. The onboarding question logic is independently implemented.
- [wingkwong/react-quiz-component](https://github.com/wingkwong/react-quiz-component) — MIT-licensed reference for answer feedback and quiz state. No package code is imported.
- [Purpleknife/Simon](https://github.com/Purpleknife/Simon) and [Mamoonalatif/SimonSays-MemoryGame](https://github.com/Mamoonalatif/SimonSays-MemoryGame) — references for the watch-and-repeat color sequence. Neither repository declares a license, so no code, sounds, or artwork were copied.

The portrait ruins backdrop and watermelon illustration in `assets/images/onboarding-minigame-*.webp` were generated specifically for this project. The fruit illustration is a WebP with an alpha-transparent background.
