"""
Lab 4: Intelligent Text Analytics & Complexity Explorer
Beginner-friendly Python program.

Features:
1. Reads text from sample_text.txt
2. Calculates character, word, and sentence counts
3. Displays the most frequent words
4. Searches for a word entered by the user
5. Compares the runtime of a simple linear search and set lookup
6. Saves runtime measurements to runtime_results.csv
"""

import re
import time
import csv
from collections import Counter


def read_text(file_name):
    """Read the sample text file."""
    with open(file_name, "r", encoding="utf-8") as file:
        return file.read()


def clean_words(text):
    """Convert text to lowercase and extract words."""
    return re.findall(r"\b[a-zA-Z']+\b", text.lower())


def analyze_text(text):
    """Display basic text statistics and word frequency."""
    words = clean_words(text)
    characters = len(text)
    characters_without_spaces = len(text.replace(" ", "").replace("\n", ""))
    sentences = re.split(r"[.!?]+", text)
    sentence_count = len([sentence for sentence in sentences if sentence.strip()])

    print("\n========== TEXT ANALYSIS ==========")
    print("Total characters:", characters)
    print("Characters (excluding spaces/newlines):", characters_without_spaces)
    print("Total words:", len(words))
    print("Total sentences:", sentence_count)

    print("\nTop 10 most frequent words:")
    word_counts = Counter(words)
    for word, count in word_counts.most_common(10):
        print(word, ":", count)

    return words


def search_word(words, search_term):
    """Search for a word and report its frequency."""
    search_term = search_term.lower()
    count = words.count(search_term)
    print("\n========== WORD SEARCH ==========")
    if count > 0:
        print("'" + search_term + "' was found", count, "time(s).")
    else:
        print("'" + search_term + "' was not found.")


def linear_search(data, target):
    """Check each item one by one: O(n) time."""
    for item in data:
        if item == target:
            return True
    return False


def benchmark_algorithms(words):
    """Compare linear search with set lookup for increasing input sizes."""
    print("\n========== COMPLEXITY EXPLORER ==========")
    print("Comparing linear search (O(n)) with set lookup (average O(1)).")

    unique_words = list(dict.fromkeys(words))
    if not unique_words:
        print("No words available for benchmarking.")
        return

    sizes = []
    linear_times = []
    set_times = []

    # Repeat each operation to make small runtimes easier to measure.
    repeat_count = 1000
    for size in [100, 500, 1000, 2000, 4000]:
        data = (unique_words * ((size // len(unique_words)) + 1))[:size]
        target = "__word_not_present__"  # Worst-case linear search: target is absent

        start = time.perf_counter()
        for _ in range(repeat_count):
            linear_search(data, target)
        linear_elapsed = time.perf_counter() - start

        word_set = set(data)
        start = time.perf_counter()
        for _ in range(repeat_count):
            target in word_set
        set_elapsed = time.perf_counter() - start

        sizes.append(size)
        linear_times.append(linear_elapsed)
        set_times.append(set_elapsed)

        print("Input size:", size,
              "| Linear search:", format(linear_elapsed, ".6f"), "seconds",
              "| Set lookup:", format(set_elapsed, ".6f"), "seconds")

    with open("runtime_results.csv", "w", newline="", encoding="utf-8") as file:
        writer = csv.writer(file)
        writer.writerow(["Input Size", "Linear Search (seconds)", "Set Lookup (seconds)"])
        for i in range(len(sizes)):
            writer.writerow([sizes[i], linear_times[i], set_times[i]])

    print("\nRuntime data saved to runtime_results.csv.")
    return sizes, linear_times, set_times


def main():
    print("LAB 4: INTELLIGENT TEXT ANALYTICS & COMPLEXITY EXPLORER")
    try:
        text = read_text("sample_text.txt")
    except FileNotFoundError:
        print("Error: sample_text.txt was not found.")
        print("Keep sample_text.txt in the same folder as main.py.")
        return

    words = analyze_text(text)
    search_term = input("\nEnter a word to search for (example: data): ").strip()
    if search_term:
        search_word(words, search_term)
    else:
        print("No search word entered; skipping word search.")

    benchmark_algorithms(words)
    print("\nAnalysis completed successfully.")


if __name__ == "__main__":
    main()
