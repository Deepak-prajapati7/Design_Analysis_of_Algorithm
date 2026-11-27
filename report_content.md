# Lab 4: Intelligent Text Analytics & Complexity Explorer

## Aim
To perform basic text analytics on a text file and explore how the runtime of search algorithms changes as the input size increases.

## Tools and Technologies
- Python 3
- VS Code
- Python built-in modules: `re`, `time`, `csv`, and `collections`

## Working
The program reads `sample_text.txt`, converts the text to lowercase, and extracts words using a regular expression. It calculates character, word, and sentence counts. It then uses `Counter` to display the ten most frequent words and allows the user to search for a word.

The complexity experiment compares a linear search through a list with membership lookup in a Python set. Both methods are run 1,000 times for increasing input sizes. The search target is deliberately absent from the list so linear search measures its worst-case scan. The measured times are saved in `runtime_results.csv`.

## Algorithm Complexity
| Operation | Expected time complexity | Explanation |
|---|---|---|
| Word extraction | O(n) | The text is scanned to identify words. |
| Frequency counting with Counter | O(w) average | Each extracted word is processed; w is the number of words. |
| Linear search | O(n) | In the worst case, every list item may be checked. |
| Set membership lookup | O(1) average | Hash-based lookup is constant time on average; worst-case behavior can be slower. |

## Runtime Table
| Input size | Linear search (s) | Set lookup (s) |
|---:|---:|---:|
| 100 | 0.001359 | 0.000021 |
| 500 | 0.005695 | 0.000021 |
| 1000 | 0.012608 | 0.000020 |
| 2000 | 0.024658 | 0.000020 |
| 4000 | 0.045829 | 0.000023 |

## Chart
See `runtime_comparison.png`. The chart compares the total time for 1,000 searches at each input size.

## Conclusion
The program successfully performs basic text analytics, including counting characters, words, sentences, and frequent words. The benchmark demonstrates that linear search generally takes longer as the input size increases, while set lookup is usually much faster on average. This illustrates why selecting an appropriate data structure can improve program efficiency. Actual runtime values may vary between systems.

## Screenshots
Insert `screenshots/program_output.png` and `screenshots/runtime_output.png` into the screenshots section of the report. Insert `runtime_comparison.png` in the chart section.
